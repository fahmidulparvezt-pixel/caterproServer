import { Router } from "express";
import { z } from "zod";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { ApiError, asyncHandler, escapeRegex, toObjectId, validate } from "../utils/helpers.js";

const router = Router();
const col = () => getDB().collection("bookings");

// Booking status: pending -> confirmed -> preparation -> in_progress -> completed
// (or rejected / cancelled). paymentStatus: unpaid | pending | paid | failed | refunded
const NEXT_STATUS = { confirmed: "preparation", preparation: "in_progress", in_progress: "completed" };

const bookingSchema = z.object({
  packageId: z.string().min(1),
  eventType: z.string().trim().min(2).max(60),
  eventDate: z.string().refine((d) => !Number.isNaN(Date.parse(d)), "Invalid date"),
  location: z.string().trim().min(5).max(250),
  guestCount: z.number().int().min(1).max(10000),
  specialInstructions: z.string().trim().max(1000).default(""),
});

const withFlags = (b) => ({ ...b, awaitingPayment: b.status === "completed" && b.paymentStatus !== "paid" });

// Customer: create booking. Price/total are always computed on the server.
router.post("/", verifyToken, requireRole("customer"), validate(bookingSchema), asyncHandler(async (req, res) => {
  const { packageId, eventDate, guestCount, ...rest } = req.body;
  const pkg = await getDB().collection("packages").findOne({ _id: toObjectId(packageId, "packageId"), status: "published" });
  if (!pkg) throw new ApiError(404, "Package not available");
  if (guestCount < pkg.minGuests)
    throw new ApiError(400, `Minimum ${pkg.minGuests} guests required for this package`);

  const date = new Date(eventDate);
  const tomorrow = new Date(); tomorrow.setHours(0, 0, 0, 0); tomorrow.setDate(tomorrow.getDate() + 1);
  if (date < tomorrow) throw new ApiError(400, "Event date must be in the future");

  const doc = {
    ...rest,
    eventDate: date,
    guestCount,
    packageId: String(pkg._id),
    managerId: pkg.managerId,
    customerId: req.user.id,
    customerName: req.user.name,
    customerEmail: req.user.email,
    // snapshot so history is preserved if the package changes or is removed
    packageSnapshot: {
      name: pkg.name, image: pkg.image, category: pkg.category,
      pricePerPerson: pkg.pricePerPerson, menuItems: pkg.menuItems, businessName: pkg.businessName,
    },
    pricePerPerson: pkg.pricePerPerson,
    totalAmount: pkg.pricePerPerson * guestCount,
    status: "pending",
    paymentStatus: "unpaid",
    statusHistory: [{ status: "pending", at: new Date() }],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const r = await col().insertOne(doc);
  res.status(201).json({ data: withFlags({ _id: r.insertedId, ...doc }) });
}));

// Customer: my bookings
router.get("/mine", verifyToken, requireRole("customer"), asyncHandler(async (req, res) => {
  const data = await col().find({ customerId: req.user.id }).sort({ createdAt: -1 }).toArray();
  res.json({ data: data.map(withFlags) });
}));

// Manager: requests/events for own packages. ?scope=requests|events
router.get("/manager/list", verifyToken, requireRole("manager"), asyncHandler(async (req, res) => {
  const filter = { managerId: req.user.id };
  if (req.query.scope === "requests") filter.status = { $in: ["pending", "rejected"] };
  if (req.query.scope === "events") filter.status = { $in: ["confirmed", "preparation", "in_progress", "completed"] };
  const data = await col().find(filter).sort({ eventDate: 1 }).toArray();
  res.json({ data: data.map(withFlags) });
}));

// Admin: all bookings with filters
router.get("/admin/all", verifyToken, requireRole("admin"), asyncHandler(async (req, res) => {
  const { customer, managerId, status, paymentStatus, from, to } = req.query;
  const filter = {};
  if (customer) filter.customerName = { $regex: escapeRegex(String(customer)), $options: "i" };
  if (managerId) filter.managerId = String(managerId);
  if (status) filter.status = String(status);
  if (paymentStatus) filter.paymentStatus = String(paymentStatus);
  if (from || to) {
    filter.eventDate = {};
    if (from) filter.eventDate.$gte = new Date(from);
    if (to) filter.eventDate.$lte = new Date(to);
  }
  const data = await col().find(filter).sort({ createdAt: -1 }).toArray();
  res.json({ data: data.map(withFlags) });
}));

// Single booking (owner customer, owner manager, or admin)
router.get("/:id", verifyToken, asyncHandler(async (req, res) => {
  const b = await col().findOne({ _id: toObjectId(req.params.id) });
  if (!b) throw new ApiError(404, "Booking not found");
  const { id, role } = req.user;
  const allowed = role === "admin" || b.customerId === id || b.managerId === id;
  if (!allowed) throw new ApiError(403, "You cannot access this booking");
  res.json({ data: withFlags(b) });
}));

// Customer: cancel while pending
router.patch("/:id/cancel", verifyToken, requireRole("customer"), asyncHandler(async (req, res) => {
  const r = await col().findOneAndUpdate(
    { _id: toObjectId(req.params.id), customerId: req.user.id, status: "pending" },
    { $set: { status: "cancelled", updatedAt: new Date() }, $push: { statusHistory: { status: "cancelled", at: new Date() } } },
    { returnDocument: "after" }
  );
  if (!r) throw new ApiError(400, "Only your pending bookings can be cancelled");
  res.json({ data: r });
}));

// Manager: accept / reject
router.patch("/:id/decision", verifyToken, requireRole("manager"), asyncHandler(async (req, res) => {
  const { action } = req.body;
  if (!["accept", "reject"].includes(action)) throw new ApiError(400, "action must be accept or reject");
  const status = action === "accept" ? "confirmed" : "rejected";
  const r = await col().findOneAndUpdate(
    { _id: toObjectId(req.params.id), managerId: req.user.id, status: "pending" },
    { $set: { status, updatedAt: new Date() }, $push: { statusHistory: { status, at: new Date() } } },
    { returnDocument: "after" }
  );
  if (!r) throw new ApiError(400, "Only your pending requests can be accepted or rejected");
  res.json({ data: r });
}));

// Manager: advance event progress one step at a time. Cannot touch paymentStatus.
router.patch("/:id/progress", verifyToken, requireRole("manager"), asyncHandler(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const b = await col().findOne({ _id, managerId: req.user.id });
  if (!b) throw new ApiError(404, "Booking not found");
  const next = NEXT_STATUS[b.status];
  if (!next) throw new ApiError(400, `Cannot advance a booking that is ${b.status}`);
  const r = await col().findOneAndUpdate(
    { _id, status: b.status },
    { $set: { status: next, updatedAt: new Date() }, $push: { statusHistory: { status: next, at: new Date() } } },
    { returnDocument: "after" }
  );
  res.json({ data: withFlags(r) });
}));

export default router;
