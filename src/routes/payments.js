import { Router } from "express";
import crypto from "node:crypto";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { ApiError, asyncHandler, toObjectId } from "../utils/helpers.js";

const router = Router();
const bookings = () => getDB().collection("bookings");
const transactions = () => getDB().collection("transactions");

const isLive = () => process.env.SSLC_IS_LIVE === "true";
const gatewayBase = () => (isLive() ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com");
const clientUrl = () => (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
const serverUrl = () => process.env.SERVER_URL || "http://localhost:5000";

const newTranId = () => `CP${Date.now()}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

// Ask SSLCommerz server to confirm the payment (never trust the browser callback alone).
async function validateWithGateway(valId) {
  const url = new URL(`${gatewayBase()}/validator/api/validationserverAPI.php`);
  url.searchParams.set("val_id", valId);
  url.searchParams.set("store_id", process.env.SSLC_STORE_ID);
  url.searchParams.set("store_passwd", process.env.SSLC_STORE_PASSWORD);
  url.searchParams.set("format", "json");
  const r = await fetch(url);
  if (!r.ok) throw new ApiError(502, "Payment gateway validation failed");
  return r.json();
}

/**
 * Verifies a payment and marks booking + transaction as paid.
 * Safe to call many times (success redirect + IPN): it never pays twice.
 * Returns true if the booking is paid after this call.
 */
async function finalizePayment(tranId, valId) {
  const txn = await transactions().findOne({ tranId });
  if (!txn) return false;
  if (txn.status === "success") return true;
  if (!valId) return false;

  const v = await validateWithGateway(valId);
  const okStatus = ["VALID", "VALIDATED"].includes(v.status);
  const okTran = v.tran_id === tranId;
  const okAmount = Math.abs(Number(v.amount) - txn.amount) < 0.01;
  if (!okStatus || !okTran || !okAmount) {
    await transactions().updateOne({ tranId, status: { $ne: "success" } }, { $set: { status: "failed", updatedAt: new Date() } });
    await bookings().updateOne(
      { _id: txn.bookingObjectId, paymentStatus: { $ne: "paid" } },
      { $set: { paymentStatus: "failed", updatedAt: new Date() } }
    );
    return false;
  }

  // Only one request can flip unpaid -> paid.
  const paid = await bookings().findOneAndUpdate(
    { _id: txn.bookingObjectId, paymentStatus: { $ne: "paid" } },
    { $set: { paymentStatus: "paid", transactionId: tranId, paidAt: new Date(), updatedAt: new Date() } }
  );
  await transactions().updateOne(
    { tranId },
    {
      $set: {
        status: "success",
        valId,
        bankTranId: v.bank_tran_id || null,
        cardType: v.card_type || null,
        paidAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
  return Boolean(paid) || true;
}

// Manager: transactions for own bookings only
router.get("/manager/list", verifyToken, requireRole("manager"), asyncHandler(async (req, res) => {
  const list = await transactions()
    .find({ managerId: req.user.id }, { projection: { valId: 0 } })
    .sort({ createdAt: -1 })
    .toArray();

  const related = await bookings()
    .find({ _id: { $in: list.map((t) => t.bookingObjectId) } }, { projection: { packageSnapshot: 1 } })
    .toArray();
  const names = new Map(related.map((b) => [String(b._id), b.packageSnapshot?.name]));

  res.json({
    data: list.map(({ bookingObjectId, ...t }) => ({ ...t, packageName: names.get(String(bookingObjectId)) || "" })),
  });
}));

// Customer: start payment for a COMPLETED booking
router.post("/init/:bookingId", verifyToken, requireRole("customer"), asyncHandler(async (req, res) => {
  const _id = toObjectId(req.params.bookingId, "bookingId");
  const b = await bookings().findOne({ _id, customerId: req.user.id });
  if (!b) throw new ApiError(404, "Booking not found");
  if (b.status !== "completed") throw new ApiError(400, "Payment is only allowed after the event is completed");
  if (b.paymentStatus === "paid") throw new ApiError(409, "This booking is already paid");

  const tranId = newTranId();
  const amount = Number(b.totalAmount); // always from DB, never from the client

  // Mark pending only if not already paid (blocks duplicate payment)
  const locked = await bookings().findOneAndUpdate(
    { _id, customerId: req.user.id, status: "completed", paymentStatus: { $ne: "paid" } },
    { $set: { paymentStatus: "pending", updatedAt: new Date() } }
  );
  if (!locked) throw new ApiError(409, "This booking cannot be paid right now");

  await transactions().insertOne({
    tranId,
    bookingId: String(_id),
    bookingObjectId: _id,
    customerId: b.customerId,
    customerName: b.customerName,
    managerId: b.managerId,
    amount,
    currency: "BDT",
    status: "initiated",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const form = new URLSearchParams({
    store_id: process.env.SSLC_STORE_ID,
    store_passwd: process.env.SSLC_STORE_PASSWORD,
    total_amount: amount.toFixed(2),
    currency: "BDT",
    tran_id: tranId,
    success_url: `${serverUrl()}/api/payments/success`,
    fail_url: `${serverUrl()}/api/payments/fail`,
    cancel_url: `${serverUrl()}/api/payments/cancel`,
    ipn_url: `${serverUrl()}/api/payments/ipn`,
    cus_name: b.customerName || "Customer",
    cus_email: b.customerEmail || "customer@example.com",
    cus_add1: b.location || "Dhaka",
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    cus_phone: "01700000000",
    shipping_method: "NO",
    product_name: b.packageSnapshot?.name || "Catering package",
    product_category: "Catering",
    product_profile: "general",
  });

  const r = await fetch(`${gatewayBase()}/gwprocess/v4/api.php`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const data = await r.json().catch(() => ({}));

  if (data.status !== "SUCCESS" || !data.GatewayPageURL) {
    await transactions().updateOne({ tranId }, { $set: { status: "failed", updatedAt: new Date() } });
    await bookings().updateOne({ _id, paymentStatus: "pending" }, { $set: { paymentStatus: "unpaid", updatedAt: new Date() } });
    throw new ApiError(502, "Could not start payment. Please try again.");
  }

  res.json({ data: { url: data.GatewayPageURL, tranId } });
}));

// SSLCommerz -> browser POST (no auth, so we verify with the gateway)
router.post("/success", asyncHandler(async (req, res) => {
  const { tran_id: tranId, val_id: valId } = req.body;
  const ok = await finalizePayment(tranId, valId).catch(() => false);
  res.redirect(303, `${clientUrl()}/payment/${ok ? "success" : "fail"}?tran_id=${encodeURIComponent(tranId || "")}`);
}));

router.post("/fail", asyncHandler(async (req, res) => {
  const { tran_id: tranId } = req.body;
  const txn = await transactions().findOne({ tranId });
  if (txn && txn.status !== "success") {
    await transactions().updateOne({ tranId }, { $set: { status: "failed", updatedAt: new Date() } });
    await bookings().updateOne(
      { _id: txn.bookingObjectId, paymentStatus: { $ne: "paid" } },
      { $set: { paymentStatus: "failed", updatedAt: new Date() } }
    );
  }
  res.redirect(303, `${clientUrl()}/payment/fail?tran_id=${encodeURIComponent(tranId || "")}`);
}));

router.post("/cancel", asyncHandler(async (req, res) => {
  const { tran_id: tranId } = req.body;
  const txn = await transactions().findOne({ tranId });
  if (txn && txn.status !== "success") {
    await transactions().updateOne({ tranId }, { $set: { status: "cancelled", updatedAt: new Date() } });
    await bookings().updateOne(
      { _id: txn.bookingObjectId, paymentStatus: { $ne: "paid" } },
      { $set: { paymentStatus: "unpaid", updatedAt: new Date() } }
    );
  }
  res.redirect(303, `${clientUrl()}/payment/cancel?tran_id=${encodeURIComponent(tranId || "")}`);
}));

// Server-to-server notification from SSLCommerz (works after deploy; localhost cannot receive it)
router.post("/ipn", asyncHandler(async (req, res) => {
  const { tran_id: tranId, val_id: valId } = req.body;
  await finalizePayment(tranId, valId).catch(() => false);
  res.status(200).json({ received: true });
}));

export default router;