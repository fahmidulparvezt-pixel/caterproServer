import { Router } from "express";
import { z } from "zod";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { ApiError, asyncHandler, toObjectId, validate } from "../utils/helpers.js";

const router = Router();
const col = () => getDB().collection("reviews");

const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(5).max(500),
});

// never expose customer or booking ids publicly
const publicFields = { _id: 0, customerName: 1, eventType: 1, packageName: 1, rating: 1, comment: 1, createdAt: 1 };

// Public: latest good reviews for the home page
router.get("/latest", asyncHandler(async (_req, res) => {
  const data = await col()
    .find({ rating: { $gte: 4 } }, { projection: publicFields })
    .sort({ createdAt: -1 })
    .limit(3)
    .toArray();
  res.json({ data });
}));

// Public: reviews of one package
router.get("/package/:packageId", asyncHandler(async (req, res) => {
  const data = await col()
    .find({ packageId: String(req.params.packageId) }, { projection: publicFields })
    .sort({ createdAt: -1 })
    .limit(20)
    .toArray();
  res.json({ data });
}));

// Customer: my review for one booking (null if none)
router.get("/booking/:bookingId", verifyToken, requireRole("customer"), asyncHandler(async (req, res) => {
  const review = await col().findOne({ _id: req.params.bookingId, customerId: req.user.id });
  res.json({ data: review });
}));

// Customer: review a completed booking, once
router.post("/:bookingId", verifyToken, requireRole("customer"), validate(reviewSchema), asyncHandler(async (req, res) => {
  const bookingId = toObjectId(req.params.bookingId, "bookingId");
  const b = await getDB().collection("bookings").findOne({ _id: bookingId, customerId: req.user.id });
  if (!b) throw new ApiError(404, "Booking not found");
  if (b.status !== "completed") throw new ApiError(400, "You can review only after the event is completed");

  const doc = {
    _id: String(b._id), // one review per booking
    packageId: b.packageId,
    managerId: b.managerId,
    customerId: req.user.id,
    customerName: req.user.name,
    eventType: b.eventType,
    packageName: b.packageSnapshot?.name || "",
    rating: req.body.rating,
    comment: req.body.comment,
    createdAt: new Date(),
  };

  try {
    await col().insertOne(doc);
  } catch (e) {
    if (e.code === 11000) throw new ApiError(409, "You have already reviewed this booking");
    throw e;
  }
  res.status(201).json({ data: doc });
}));

export default router;