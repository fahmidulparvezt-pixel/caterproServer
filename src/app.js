import express from "express";
import cors from "cors";
import categories from "./routes/categories.js";
import packages from "./routes/packages.js";
import bookings from "./routes/bookings.js";
import payments from "./routes/payments.js";
import analytics from "./routes/analytics.js";
import admin from "./routes/admin.js";
import chat from "./routes/chat.js";
import reviews from "./routes/reviews.js";

const app = express();

// Needed on hosts like Render/Railway so req.ip is the real client IP (used by chat rate limit)
app.set("trust proxy", 1);

const allowed = (process.env.CLIENT_URL || "http://localhost:3000").split(",").map((s) => s.trim());
app.use(cors({ origin: allowed, credentials: true, methods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/", (_req, res) => res.json({ name: "CaterPro API", status: "ok" }));

app.use("/api/categories", categories);
app.use("/api/packages", packages);
app.use("/api/bookings", bookings);
app.use("/api/payments", payments);
app.use("/api/analytics", analytics);
app.use("/api/admin", admin);
app.use("/api/chat", chat);
app.use("/api/reviews", reviews);

app.use((_req, res) => res.status(404).json({ message: "Route not found" }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({
    message: status === 500 ? "Internal server error" : err.message,
    details: err.details,
  });
});

export default app;