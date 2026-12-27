import { createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { ApiError, asyncHandler } from "../utils/helpers.js";

let JWKS;
const getJWKS = () =>
  (JWKS ??= createRemoteJWKSet(new URL(`${process.env.AUTH_URL}/api/auth/jwks`)));

async function findUser(id) {
  const users = getDB().collection("user"); // BetterAuth MongoDB adapter collection
  const filters = [{ id }];
  if (ObjectId.isValid(id)) filters.push({ _id: new ObjectId(id) });
  return users.findOne({ $or: filters });
}

/** Verifies the BetterAuth JWT (via JWKS) and loads the user. Role always comes from the DB. */
export const verifyToken = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw new ApiError(401, "Authentication required");

  let payload;
  try {
    ({ payload } = await jwtVerify(token, getJWKS(), {
      issuer: process.env.AUTH_URL,
      audience: process.env.AUTH_URL,
    }));
  } catch {
    throw new ApiError(401, "Invalid or expired token");
  }

  const user = await findUser(String(payload.id || payload.sub));
  if (!user) throw new ApiError(401, "User not found");
  if (user.isActive === false) throw new ApiError(403, "Account is deactivated");

  req.user = {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role || "customer",
  };
  next();
});

/** Role-based access control. Usage: requireRole("admin", "manager") */
export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(new ApiError(401, "Authentication required"));
    if (!roles.includes(req.user.role))
      return next(new ApiError(403, "You are not allowed to access this resource"));
    next();
  };
