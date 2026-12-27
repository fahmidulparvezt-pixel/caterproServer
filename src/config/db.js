import { MongoClient } from "mongodb";

let client;
let db;

export async function connectDB() {
  if (db) return db;
  client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  db = client.db(process.env.DB_NAME || "caterpro");
  await Promise.all([
    db.collection("packages").createIndex({ name: "text" }),
    db.collection("packages").createIndex({ managerId: 1 }),
    db.collection("packages").createIndex({ category: 1, pricePerPerson: 1 }),
    db.collection("bookings").createIndex({ customerId: 1 }),
    db.collection("bookings").createIndex({ managerId: 1, status: 1 }),
    db.collection("categories").createIndex({ name: 1 }, { unique: true }),
  ]);
  return db;
}

export const getDB = () => {
  if (!db) throw new Error("Database not connected");
  return db;
};
