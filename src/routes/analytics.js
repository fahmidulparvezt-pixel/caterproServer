import { Router } from "express";
import { getDB } from "../config/db.js";
import { verifyToken, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/helpers.js";

const router = Router();
const bookings = () => getDB().collection("bookings");

const monthsAgo = (n) => {
  const d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  d.setMonth(d.getMonth() - n);
  return d;
};

/**
 * Admin: platform-wide stats (optional ?managerId=...)
 * Manager: stats for their own bookings only
 */
router.get("/overview", verifyToken, requireRole("admin", "manager"), asyncHandler(async (req, res) => {
  const scope = {};
  if (req.user.role === "manager") scope.managerId = req.user.id;
  else if (req.query.managerId) scope.managerId = String(req.query.managerId);

  const [result] = await bookings().aggregate([
    { $match: scope },
    {
      $facet: {
        // Revenue only from successfully paid bookings, grouped by month (last 12 months)
        monthlyRevenue: [
          { $match: { paymentStatus: "paid", paidAt: { $gte: monthsAgo(11) } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
              revenue: { $sum: "$totalAmount" },
              bookings: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, month: "$_id", revenue: 1, bookings: 1 } },
        ],
        statusDistribution: [
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $project: { _id: 0, status: "$_id", count: 1 } },
        ],
        popularPackages: [
          { $match: { status: { $nin: ["cancelled", "rejected"] } } },
          {
            $group: {
              _id: "$packageId",
              name: { $first: "$packageSnapshot.name" },
              category: { $first: "$packageSnapshot.category" },
              bookings: { $sum: 1 },
              guests: { $sum: "$guestCount" },
              revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] } },
            },
          },
          { $sort: { bookings: -1, guests: -1 } },
          { $limit: 5 },
          { $project: { _id: 0, packageId: "$_id", name: 1, category: 1, bookings: 1, guests: 1, revenue: 1 } },
        ],
        // Completed events whose payment is still due
        awaitingPayment: [
          { $match: { status: "completed", paymentStatus: { $ne: "paid" } } },
          { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$totalAmount" } } },
          { $project: { _id: 0, count: 1, amount: 1 } },
        ],
        totals: [
          {
            $group: {
              _id: null,
              totalBookings: { $sum: 1 },
              totalRevenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] } },
            },
          },
          { $project: { _id: 0, totalBookings: 1, totalRevenue: 1 } },
        ],
      },
    },
  ]).toArray();

  const data = {
    totals: result.totals[0] || { totalBookings: 0, totalRevenue: 0 },
    monthlyRevenue: result.monthlyRevenue,
    statusDistribution: result.statusDistribution,
    popularPackages: result.popularPackages,
    awaitingPayment: result.awaitingPayment[0] || { count: 0, amount: 0 },
  };

  // Admin also gets user counts by role
  if (req.user.role === "admin") {
    const users = await getDB().collection("user").aggregate([
      { $group: { _id: { $ifNull: ["$role", "customer"] }, count: { $sum: 1 } } },
      { $project: { _id: 0, role: "$_id", count: 1 } },
    ]).toArray();
    data.userCounts = users;
  }

  res.json({ data });
}));

// Customer: own spending summary
router.get("/customer", verifyToken, requireRole("customer"), asyncHandler(async (req, res) => {
  const [result] = await bookings().aggregate([
    { $match: { customerId: req.user.id } },
    {
      $facet: {
        statusDistribution: [
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $project: { _id: 0, status: "$_id", count: 1 } },
        ],
        spent: [
          { $match: { paymentStatus: "paid" } },
          { $group: { _id: null, total: { $sum: "$totalAmount" }, count: { $sum: 1 } } },
          { $project: { _id: 0, total: 1, count: 1 } },
        ],
        awaitingPayment: [
          { $match: { status: "completed", paymentStatus: { $ne: "paid" } } },
          { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$totalAmount" } } },
          { $project: { _id: 0, count: 1, amount: 1 } },
        ],
      },
    },
  ]).toArray();

  res.json({
    data: {
      statusDistribution: result.statusDistribution,
      spent: result.spent[0] || { total: 0, count: 0 },
      awaitingPayment: result.awaitingPayment[0] || { count: 0, amount: 0 },
    },
  });
}));

export default router;