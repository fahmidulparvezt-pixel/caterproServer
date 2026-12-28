import { Router } from "express";
import { z } from "zod";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { ApiError, asyncHandler, escapeRegex, toObjectId, validate } from "../utils/helpers.js";

const router = Router();
const col = () => getDB().collection("packages");

const menuItem = z.object({
  name: z.string().trim().min(2).max(80),
  image: z.string().url().optional().or(z.literal("")),
  description: z.string().trim().max(300).default(""),
  category: z.enum(["Appetizer", "Main Course", "Dessert", "Beverage", "Side Dish"]),
});

const packageSchema = z.object({
  name: z.string().trim().min(3).max(100),
  shortDescription: z.string().trim().min(10).max(200),
  description: z.string().trim().min(30).max(3000),
  category: z.string().trim().min(2),
  image: z.string().url(),
  gallery: z.array(z.string().url()).max(6).default([]),
  pricePerPerson: z.number().positive().max(100000),
  minGuests: z.number().int().min(1).max(10000),
  menuItems: z.array(menuItem).min(1, "Add at least one menu item"),
  additionalInfo: z.string().trim().max(1000).default(""),
  status: z.enum(["published", "draft"]).default("published"),
});

// ---------- Public ----------
// GET /api/packages?q=&category=&minPrice=&maxPrice=&sort=price_asc|price_desc|newest&page=&limit=
router.get("/", asyncHandler(async (req, res) => {
  const { q, category, minPrice, maxPrice, sort = "newest" } = req.query;
  const page = Math.max(parseInt(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 9, 1), 50);

  const filter = { status: "published" };
  if (q) filter.name = { $regex: escapeRegex(String(q)), $options: "i" };
  if (category) filter.category = String(category);
  if (minPrice || maxPrice) {
    filter.pricePerPerson = {};
    if (minPrice) filter.pricePerPerson.$gte = Number(minPrice);
    if (maxPrice) filter.pricePerPerson.$lte = Number(maxPrice);
  }

  const sortMap = {
    price_asc: { pricePerPerson: 1, _id: 1 },
    price_desc: { pricePerPerson: -1, _id: 1 },
    newest: { createdAt: -1 },
  };

  const [data, total] = await Promise.all([
    col()
      .find(filter, { projection: { menuItems: 0, gallery: 0, description: 0 } })
      .sort(sortMap[sort] || sortMap.newest)
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    col().countDocuments(filter),
  ]);

  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

router.get("/featured", asyncHandler(async (_req, res) => {
  const data = await col()
    .find({ status: "published" }, { projection: { menuItems: 0, gallery: 0, description: 0 } })
    .sort({ featured: -1, createdAt: -1 })
    .limit(6)
    .toArray();
  res.json({ data });
}));

// ---------- Manager ----------
router.get("/manager/mine", verifyToken, requireRole("manager"), asyncHandler(async (req, res) => {
  res.json({ data: await col().find({ managerId: req.user.id }).sort({ createdAt: -1 }).toArray() });
}));

router.post("/", verifyToken, requireRole("manager"), validate(packageSchema), asyncHandler(async (req, res) => {
  const profile = await getDB().collection("user").findOne({ email: req.user.email });
  const doc = {
    ...req.body,
    managerId: req.user.id,
    managerName: req.user.name,
    businessName: profile?.businessName || req.user.name,
    featured: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const r = await col().insertOne(doc);
  res.status(201).json({ data: { _id: r.insertedId, ...doc } });
}));

router.put("/:id", verifyToken, requireRole("manager", "admin"), validate(packageSchema), asyncHandler(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const filter = req.user.role === "admin" ? { _id } : { _id, managerId: req.user.id };
  const current = await col().findOne(filter);
  if (!current) throw new ApiError(404, "Package not found");

  // Editing must not undo a hide or archive. Status changes for these go through /visibility.
  const locked = ["hidden", "archived"].includes(current.status);
  const update = { ...req.body, updatedAt: new Date() };
  if (locked) update.status = current.status;

  const r = await col().findOneAndUpdate(filter, { $set: update }, { returnDocument: "after" });
  if (!r) throw new ApiError(404, "Package not found");
  res.json({ data: r });
}));

// Packages with booking history are archived (soft delete) so past bookings stay intact.
router.delete("/:id", verifyToken, requireRole("manager", "admin"), asyncHandler(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const filter = req.user.role === "admin" ? { _id } : { _id, managerId: req.user.id };
  const pkg = await col().findOne(filter);
  if (!pkg) throw new ApiError(404, "Package not found");

  const hasBookings = await getDB().collection("bookings").countDocuments({ packageId: String(_id) });
  if (hasBookings) {
    await col().updateOne({ _id }, { $set: { status: "archived", updatedAt: new Date() } });
    return res.json({ message: "Package archived because it has booking history" });
  }
  await col().deleteOne({ _id });
  res.json({ message: "Package deleted" });
}));

// ---------- Admin ----------
router.get("/admin/all", verifyToken, requireRole("admin"), asyncHandler(async (req, res) => {
  const { q, category, status } = req.query;
  const filter = {};
  if (q) filter.name = { $regex: escapeRegex(String(q)), $options: "i" };
  if (category) filter.category = String(category);
  if (status) filter.status = String(status);
  res.json({ data: await col().find(filter).sort({ createdAt: -1 }).toArray() });
}));

router.patch("/:id/visibility", verifyToken, requireRole("admin"), asyncHandler(async (req, res) => {
  const { status, featured } = req.body;
  const $set = { updatedAt: new Date() };
  if (["published", "hidden", "draft", "archived"].includes(status)) $set.status = status;
  if (typeof featured === "boolean") $set.featured = featured;
  const r = await col().findOneAndUpdate({ _id: toObjectId(req.params.id) }, { $set }, { returnDocument: "after" });
  if (!r) throw new ApiError(404, "Package not found");
  res.json({ data: r });
}));

// ---------- Details (keep last: /:id) ----------
router.get("/:id", asyncHandler(async (req, res) => {
  const pkg = await col().findOne({ _id: toObjectId(req.params.id), status: "published" });
  if (!pkg) throw new ApiError(404, "Package not found");
  const m = await getDB().collection("user").findOne(
    { $or: [{ id: pkg.managerId }, ...(pkg.managerId.length === 24 ? [{ _id: new (await import("mongodb")).ObjectId(pkg.managerId) }] : [])] },
    { projection: { name: 1, businessName: 1, businessDescription: 1, businessImage: 1, phone: 1, address: 1 } }
  );
  res.json({ data: { ...pkg, manager: m || null } });
}));

export default router;