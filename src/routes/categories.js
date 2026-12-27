import { Router } from "express";
import { z } from "zod";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { ApiError, asyncHandler, toObjectId, validate } from "../utils/helpers.js";

const router = Router();
const col = () => getDB().collection("categories");

const schema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().min(10).max(300),
  image: z.string().url(),
});

router.get("/", asyncHandler(async (_req, res) => {
  res.json({ data: await col().find().sort({ name: 1 }).toArray() });
}));

router.post("/", verifyToken, requireRole("admin"), validate(schema), asyncHandler(async (req, res) => {
  try {
    const r = await col().insertOne({ ...req.body, createdAt: new Date() });
    res.status(201).json({ data: { _id: r.insertedId, ...req.body } });
  } catch (e) {
    if (e.code === 11000) throw new ApiError(409, "Category already exists");
    throw e;
  }
}));

router.put("/:id", verifyToken, requireRole("admin"), validate(schema), asyncHandler(async (req, res) => {
  const r = await col().findOneAndUpdate(
    { _id: toObjectId(req.params.id) },
    { $set: { ...req.body, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!r) throw new ApiError(404, "Category not found");
  res.json({ data: r });
}));

router.delete("/:id", verifyToken, requireRole("admin"), asyncHandler(async (req, res) => {
  const cat = await col().findOne({ _id: toObjectId(req.params.id) });
  if (!cat) throw new ApiError(404, "Category not found");
  const inUse = await getDB().collection("packages").countDocuments({ category: cat.name });
  if (inUse) throw new ApiError(409, "Category is used by existing packages");
  await col().deleteOne({ _id: cat._id });
  res.json({ message: "Category deleted" });
}));

export default router;
