import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { ApiError, asyncHandler, escapeRegex, validate } from "../utils/helpers.js";

const router = Router();
router.use(verifyToken, requireRole("admin"));

const users = () => getDB().collection("user");
const transactions = () => getDB().collection("transactions");

const userFilter = (id) => {
  const or = [{ id }];
  if (ObjectId.isValid(id)) or.push({ _id: new ObjectId(id) });
  return { $or: or };
};

const listByRole = (role) =>
  asyncHandler(async (req, res) => {
    const { q, status } = req.query;
    const filter = role === "customer" ? { $or: [{ role: "customer" }, { role: { $exists: false } }] } : { role };
    const and = [filter];
    if (q) {
      const rx = { $regex: escapeRegex(String(q)), $options: "i" };
      and.push({ $or: [{ name: rx }, { email: rx }] });
    }
    if (status === "active") and.push({ isActive: { $ne: false } });
    if (status === "inactive") and.push({ isActive: false });

    const data = await users().find({ $and: and }).sort({ createdAt: -1 }).toArray();
    res.json({ data });
  });

router.get("/managers", listByRole("manager"));
router.get("/customers", listByRole("customer"));

// One user with related packages (managers) and bookings
router.get("/users/:id", asyncHandler(async (req, res) => {
  const user = await users().findOne(userFilter(req.params.id));
  if (!user) throw new ApiError(404, "User not found");

  const id = String(user._id);
  const isManager = user.role === "manager";
  const [packages, bookings] = await Promise.all([
    isManager
      ? getDB().collection("packages").find({ managerId: id }).sort({ createdAt: -1 }).toArray()
      : [],
    getDB()
      .collection("bookings")
      .find(isManager ? { managerId: id } : { customerId: id })
      .sort({ createdAt: -1 })
      .toArray(),
  ]);

  res.json({ data: { user, packages, bookings } });
}));

// Activate / deactivate a user (cannot touch admins or yourself)
router.patch("/users/:id/status", validate(z.object({ isActive: z.boolean() })), asyncHandler(async (req, res) => {
  const target = await users().findOne(userFilter(req.params.id));
  if (!target) throw new ApiError(404, "User not found");
  if (target.role === "admin") throw new ApiError(400, "Admin accounts cannot be changed here");
  if (String(target._id) === req.user.id) throw new ApiError(400, "You cannot change your own status");

  await users().updateOne({ _id: target._id }, { $set: { isActive: req.body.isActive, updatedAt: new Date() } });
  res.json({ data: { id: String(target._id), isActive: req.body.isActive } });
}));

// Change role. Existing admins cannot be changed from the API.
router.patch("/users/:id/role", validate(z.object({ role: z.enum(["customer", "manager", "admin"]) })), asyncHandler(async (req, res) => {
  const target = await users().findOne(userFilter(req.params.id));
  if (!target) throw new ApiError(404, "User not found");
  if (target.role === "admin") throw new ApiError(400, "Admin accounts cannot be changed here");

  await users().updateOne({ _id: target._id }, { $set: { role: req.body.role, updatedAt: new Date() } });
  res.json({ data: { id: String(target._id), role: req.body.role } });
}));

// All transactions with filters + pagination. ?status=&q=&from=&to=&page=&limit=
router.get("/transactions", asyncHandler(async (req, res) => {
  const { status, q, from, to } = req.query;
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 10));

  const filter = {};
  if (status) filter.status = String(status);
  if (q) {
    const rx = { $regex: escapeRegex(String(q)), $options: "i" };
    filter.$or = [{ tranId: rx }, { customerName: rx }];
  }
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }

  const [data, total, sum] = await Promise.all([
    transactions().find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    transactions().countDocuments(filter),
    transactions().aggregate([
      { $match: { ...filter, status: "success" } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]).toArray(),
  ]);

  res.json({
    data,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit), successAmount: sum[0]?.total || 0 },
  });
}));

export default router;