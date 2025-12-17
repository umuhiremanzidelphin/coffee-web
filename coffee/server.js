import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import bodyParser from "body-parser";
import mysql from "mysql2";
import multer from "multer";
import path from "path";
import http from "http";
import { Server } from "socket.io";
import fs from "fs";
import { fileURLToPath } from "url"; // ✅ FIX: Import fileURLToPath

dotenv.config();

// ✅ FIX: Create __dirname for ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);

// ✅ Socket.IO setup
const io = new Server(server, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"],
  },
});

// ✅ Middleware
app.use(cors());
app.use(express.json());
app.use(bodyParser.urlencoded({ extended: true }));

// ✅ Ensure uploads folder exists
if (!fs.existsSync("uploads")) fs.mkdirSync("uploads");

// ✅ Serve static images
app.use("/uploads", express.static("uploads"));

// ✅ Multer setup for profile images
const profileStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!fs.existsSync("uploads/profiles")) fs.mkdirSync("uploads/profiles", { recursive: true });
    cb(null, "uploads/profiles");
  },
  filename: (req, file, cb) => cb(null, Date.now() + path.extname(file.originalname)),
});
const profileUpload = multer({ storage: profileStorage });

// ✅ Multer setup for menu/table image uploads (This can be reused)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, "uploads/"),
  filename: (req, file, cb) => cb(null, Date.now() + path.extname(file.originalname)),
});
const upload = multer({ storage }); // This middleware will be used for tables

// ✅ MySQL Connection
const db = mysql.createConnection({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "f_and_f_coffee",
});

db.connect((err) => {
  if (err) {
    console.error("❌ MySQL connection failed:", err);
  } else {
    console.log("✅ Connected to MySQL Database");
  }
});

// ✅ Email setup
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

// ✅ Helper: generate 6-digit reset code
function generateResetCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// =============================
// 📦 DATABASE TABLE CREATION
// =============================
db.query(
  `CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(255),
    email VARCHAR(255) UNIQUE,
    phone VARCHAR(20),
    password VARCHAR(255),
    profileImage VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`
);

db.query(
  `CREATE TABLE IF NOT EXISTS admins (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(255),
    email VARCHAR(255) UNIQUE,
    password VARCHAR(255),
    reset_code VARCHAR(10),
    reset_expiry BIGINT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`
);

db.query(
  `CREATE TABLE IF NOT EXISTS menu (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255),
    price DECIMAL(10,2),
    currency VARCHAR(10),
    description TEXT,
    image VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`
);

// ✅ NEW: Create 'tables' table for the new feature
db.query(
  `CREATE TABLE IF NOT EXISTS tables (
    id INT AUTO_INCREMENT PRIMARY KEY,
    table_number VARCHAR(50) UNIQUE NOT NULL,
    table_image VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`,
  (err) => {
    if (err) {
      console.error("❌ Error creating 'tables' table:", err);
    } else {
      console.log("✅ 'tables' table ready.");
    }
  }
);

db.query(
  `CREATE TABLE IF NOT EXISTS bookings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255),
    email VARCHAR(255),
    table_id VARCHAR(50),
    date DATE,
    time TIME,
    status VARCHAR(50) DEFAULT 'Pending',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`
);

// Added payments table for profile functionality
db.query(
  `CREATE TABLE IF NOT EXISTS payments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT,
    order_id INT,
    amount DECIMAL(10,2),
    currency VARCHAR(10) DEFAULT 'RWF',
    payment_method VARCHAR(50),
    status VARCHAR(20) DEFAULT 'pending',
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`
);

// =============================
// 👤 USER AUTH ROUTES
// =============================

// ✅ User Signup
app.post("/api/signup", (req, res) => {
  const { username, email, phone, password, confirmPassword } = req.body;
  if (!username || !email || !phone || !password || !confirmPassword)
    return res.status(400).json({ message: "All fields are required." });
  if (password !== confirmPassword)
    return res.status(400).json({ message: "Passwords do not match." });

  db.query("SELECT * FROM users WHERE email = ?", [email], async (err, results) => {
    if (err) return res.status(500).json({ message: "Database error" });
    if (results.length > 0)
      return res.status(400).json({ message: "Email already exists." });

    const hashed = await bcrypt.hash(password, 10);
    db.query(
      "INSERT INTO users (username, email, phone, password) VALUES (?, ?, ?, ?)",
      [username, email, phone, hashed],
      (err) => {
        if (err) return res.status(500).json({ message: "Database error" });
        res.status(201).json({ message: "Account created successfully!" });
      }
    );
  });
});

// ✅ User Login
app.post("/api/login", (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return res.status(400).json({ message: "Email and password required." });

  db.query("SELECT * FROM users WHERE email = ?", [email], async (err, results) => {
    if (err) return res.status(500).json({ message: "Database error" });
    if (results.length === 0)
      return res.status(400).json({ message: "Invalid email or password." });

    const user = results[0];
    const match = await bcrypt.compare(password, user.password);
    if (!match)
      return res.status(400).json({ message: "Invalid email or password." });

    const token = jwt.sign(
      { id: user.id, email: user.email },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    // IMPORTANT FIX: Send user ID and profileImage to frontend
    res.json({
      message: "Login successful.",
      token,
      id: user.id,
      username: user.username,
      email: user.email,
      phone: user.phone,
      profileImage: user.profileImage, // Send profile image path
    });
  });
});

// ✅ Forgot Password (User)
app.post("/api/forgot-password", (req, res) => {
  const { email } = req.body;
  db.query("SELECT * FROM users WHERE email = ?", [email], (err, results) => {
    if (err) return res.status(500).json({ message: "Database error" });
    if (results.length === 0)
      return res.status(400).json({ message: "Email not found." });

    const token = jwt.sign({ email }, process.env.JWT_SECRET, { expiresIn: "15m" });
    const resetLink = `http://localhost:3000/reset-password/${token}`;

    transporter.sendMail(
      {
        from: `"F&F Coffee" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: "Password Reset Request",
        html: `<h3>Password Reset</h3>
               <p>Click below to reset your password (valid 15 mins):</p>
               <a href="${resetLink}">${resetLink}</a>`,
      },
      (err) => {
        if (err) return res.status(500).json({ message: "Failed to send email" });
        res.json({ message: "Password reset link sent to your email." });
      }
    );
  });
});

// ✅ Reset Password (User)
app.post("/api/reset-password/:token", (req, res) => {
  const { token } = req.params;
  const { newPassword } = req.body;
  if (!newPassword) return res.status(400).json({ message: "Password required" });

  jwt.verify(token, process.env.JWT_SECRET, async (err, decoded) => {
    if (err) return res.status(400).json({ message: "Invalid or expired token" });

    const hashed = await bcrypt.hash(newPassword, 10);
    db.query("UPDATE users SET password = ? WHERE email = ?", [hashed, decoded.email], (err) => {
      if (err) return res.status(500).json({ message: "Database error" });
      res.json({ message: "Password reset successfully" });
    });
  });
});

// =============================
// 👑 ADMIN AUTH ROUTES
// =============================

// ✅ Admin Register
app.post("/api/admin/register", async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password)
    return res.status(400).json({ success: false, message: "All fields required" });

  const [existing] = await db.promise().query("SELECT * FROM admins WHERE email = ?", [email]);
  if (existing.length > 0)
    return res.status(400).json({ success: false, message: "Email already exists" });

  const hashed = await bcrypt.hash(password, 10);
  await db
    .promise()
    .query("INSERT INTO admins (username, email, password) VALUES (?, ?, ?)", [
      username,
      email,
      hashed,
    ]);

  res.json({ success: true, message: "Admin registered successfully" });
});

// ✅ Admin Login
app.post("/api/admin/login", async (req, res) => {
  const { email, password } = req.body;
  const [rows] = await db.promise().query("SELECT * FROM admins WHERE email = ?", [email]);
  if (rows.length === 0)
    return res.status(400).json({ success: false, message: "Invalid credentials" });

  const admin = rows[0];
  const valid = await bcrypt.compare(password, admin.password);
  if (!valid)
    return res.status(400).json({ success: false, message: "Invalid credentials" });

  const token = jwt.sign(
    { id: admin.id, email: admin.email },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );

  res.json({
    success: true,
    message: "Login successful",
    token,
    admin: { id: admin.id, username: admin.username, email: admin.email },
  });
});

// ✅ Admin Forgot Password (6-digit code)
app.post("/api/admin/forgot", async (req, res) => {
  const { email } = req.body;
  const [rows] = await db.promise().query("SELECT * FROM admins WHERE email = ?", [email]);
  if (rows.length === 0)
    return res.status(400).json({ success: false, message: "Email not found" });

  const code = generateResetCode();
  const expiry = Date.now() + 10 * 60 * 1000; // Fixed: Added semicolon
  await db
    .promise()
    .query("UPDATE admins SET reset_code = ?, reset_expiry = ? WHERE email = ?", [
      code,
      expiry,
      email,
    ]);

  await transporter.sendMail({
    from: `"F&F Coffee Admin" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: "Your Password Reset Code",
    html: `<h3>Your Reset Code</h3><h2>${code}</h2><p>Expires in 10 minutes.</p>`,
  });

  res.json({ success: true, message: "Reset code sent to your email" });
});

// ✅ Verify Reset Code
app.post("/api/admin/reset/verify", async (req, res) => {
  const { email, code } = req.body;
  const [rows] = await db
    .promise()
    .query("SELECT * FROM admins WHERE email = ? AND reset_code = ?", [email, code]);
  if (rows.length === 0)
    return res.status(400).json({ success: false, message: "Invalid reset code" });

  const admin = rows[0];
  if (Date.now() > admin.reset_expiry)
    return res.status(400).json({ success: false, message: "Code expired" });

  res.json({ success: true, message: "Code verified" });
});

// ✅ Reset Admin Password
app.post("/api/admin/reset", async (req, res) => {
  const { email, code, newPassword } = req.body;
  const [rows] = await db
    .promise()
    .query("SELECT * FROM admins WHERE email = ? AND reset_code = ?", [email, code]);
  if (rows.length === 0)
    return res.status(400).json({ success: false, message: "Invalid reset code" });

  const admin = rows[0];
  if (Date.now() > admin.reset_expiry)
    return res.status(400).json({ success: false, message: "Code expired" });

  const hashed = await bcrypt.hash(newPassword, 10);
  await db
    .promise()
    .query(
      "UPDATE admins SET password = ?, reset_code = NULL, reset_expiry = NULL WHERE email = ?",
      [hashed, email]
    );

  res.json({ success: true, message: "Password reset successfully" });
});

// =============================
// 🪑 TABLES MANAGEMENT ROUTES
// =============================

/// ✅ UPDATED: Get all tables with full image URLs
app.get("/api/tables", (req, res) => {
  const sql = "SELECT * FROM tables ORDER BY id DESC";
  db.query(sql, (err, results) => {
    if (err) {
      console.error("Failed to fetch tables:", err);
      return res.status(500).json({ success: false, message: "Failed to fetch tables" });
    }

    // Create a new array with the full image URL for each table
    const tablesWithFullImageUrl = results.map(table => {
      return {
        ...table, // Copy all existing properties (id, table_number, etc.)
        table_image: `${req.protocol}://${req.get('host')}${table.table_image}` // Construct the full URL
      };
    });

    res.json(tablesWithFullImageUrl);
  });
});

// ✅ Add a new table (Your existing code - no changes needed)
app.post("/api/tables", upload.single("tableImage"), (req, res) => {
  const { tableNumber } = req.body;
  if (!tableNumber || !req.file) {
    return res.status(400).json({ success: false, message: "Table number and image are required." });
  }
  const imagePath = `/uploads/${req.file.filename}`;
  const sql = "INSERT INTO tables (table_number, table_image) VALUES (?, ?)";
  db.query(sql, [tableNumber, imagePath], (err, result) => {
    if (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({ success: false, message: "Table number already exists." });
      }
      console.error("Failed to add table:", err);
      return res.status(500).json({ success: false, message: "Failed to add table." });
    }
    res.status(201).json({ success: true, message: "Table added successfully!", table: { id: result.insertId, tableNumber, tableImage: imagePath } });
  });
});


// ✅ NEW: Edit an existing table
app.put("/api/tables/:id", upload.single("tableImage"), (req, res) => {
  const { id } = req.params;
  const { tableNumber } = req.body;

  if (!tableNumber) {
    return res.status(400).json({ success: false, message: "Table number is required." });
  }

  let sql;
  let params;

  // Check if a new image was uploaded
  if (req.file) {
    // If a new image is uploaded, update both number and image
    const newImagePath = `/uploads/${req.file.filename}`;
    sql = "UPDATE tables SET table_number = ?, table_image = ? WHERE id = ?";
    params = [tableNumber, newImagePath, id];
  } else {
    // If no new image, only update the table number
    sql = "UPDATE tables SET table_number = ? WHERE id = ?";
    params = [tableNumber, id];
  }

  db.query(sql, params, (err, result) => {
    if (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({ success: false, message: "Table number already exists." });
      }
      console.error("Failed to update table:", err);
      return res.status(500).json({ success: false, message: "Failed to update table." });
    }
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Table not found." });
    }
    res.json({ success: true, message: "Table updated successfully!" });
  });
});

// ==============================
// DELETE TABLE (FINAL WORKING VERSION)
// ==============================
app.delete("/api/tables/:id", (req, res) => {
  const { id } = req.params;

  // 1. Find table to get image
  const findSql = "SELECT table_image FROM tables WHERE id = ?";
  db.query(findSql, [id], (err, results) => {
    if (err) {
      console.error("🔥 Error finding table:", err);
      return res.status(500).json({ success: false, message: "Database error." });
    }

    if (results.length === 0) {
      return res.status(404).json({ success: false, message: "Table not found." });
    }

    const imageFilename = results[0].table_image;

    // Build correct path (handles uploads/... or filename only)
    let filePath = null;
    if (imageFilename) {
      filePath = path.join(__dirname, "uploads", path.basename(imageFilename));
    }

    // 2. Delete table row
    const deleteSql = "DELETE FROM tables WHERE id = ?";
    db.query(deleteSql, [id], (err, result) => {
      if (err) {
        console.error("🔥 Error deleting table:", err);
        return res.status(500).json({ success: false, message: "Database delete error." });
      }

      if (result.affectedRows === 0) {
        return res.status(404).json({ success: false, message: "Table not found during deletion." });
      }

      // 3. Delete image without blocking DB response
      if (filePath) {
        fs.unlink(filePath, (fsErr) => {
          if (fsErr) {
            console.error("⚠️ Failed to delete image:", fsErr);
          } else {
            console.log("🗑️ Image deleted:", filePath);
          }
        });
      }

      // 4. Success response
      return res.json({ success: true, message: "Table deleted successfully!" });
    });
  });
});


// ... rest of your server.js file (MENU ROUTES, etc.)

// =============================
// ☕ MENU ROUTES
// =============================
app.get("/api/menu", (req, res) => {
  db.query("SELECT * FROM menu ORDER BY id DESC", (err, results) => {
    if (err) return res.status(500).json({ error: "Failed to fetch menu" });
    res.json(results);
  });
});

app.post("/api/menu", upload.single("image"), (req, res) => {
  const { name, price, currency, description } = req.body;
  const image = req.file ? `/uploads/${req.file.filename}` : "";
  if (!name || !price || !currency)
    return res.status(400).json({ error: "Missing fields" });

  db.query(
    "INSERT INTO menu (name, price, currency, description, image) VALUES (?, ?, ?, ?, ?)",
    [name, price, currency, description, image],
    (err, result) => {
      if (err) return res.status(500).json({ error: "Failed to add menu item" });
      res.json({ success: true, message: "Menu item added", id: result.insertId });
    }
  );
});

app.delete("/api/menu/:id", (req, res) => {
  db.query("DELETE FROM menu WHERE id = ?", [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: "Failed to delete menu item" });
    res.json({ success: true, message: "Menu item deleted" });
  });
});

// =============================
// 📅 BOOKINGS ROUTES
// =============================
app.get("/api/bookings", (req, res) => {
  db.query("SELECT * FROM bookings ORDER BY created_at DESC", (err, results) => {
    if (err) return res.status(500).json({ error: "Failed to fetch bookings" });
    res.json(results);
  });
});

app.post("/api/bookings", (req, res) => {
  const { name, email, table_id, date, time } = req.body;
  if (!name || !email || !table_id || !date || !time)
    return res.status(400).json({ error: "All fields are required" });

  const sql =
    "INSERT INTO bookings (name, email, table_id, date, time, status, created_at) VALUES (?, ?, ?, ?, ?, 'Pending', NOW())";
  db.query(sql, [name, email, table_id, date, time], (err, result) => {
    if (err) return res.status(500).json({ error: "Failed to create booking" });

    const booking = {
      id: result.insertId,
      name,
      email,
      table_id,
      date,
      time,
      status: "Pending",
      created_at: new Date(),
    };
    io.emit("newBooking", booking);
    res.json({ success: true, message: "Booking created", booking });
  });
});

app.put("/api/bookings/:id", (req, res) => {
  const { status } = req.body;
  db.query("UPDATE bookings SET status = ? WHERE id = ?", [status, req.params.id], (err) => {
    if (err) return res.status(500).json({ error: "Failed to update booking" });
    res.json({ success: true, message: "Booking status updated" });
  });
});

app.delete("/api/bookings/:id", (req, res) => {
  db.query("DELETE FROM bookings WHERE id = ?", [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: "Failed to delete booking" });
    res.json({ success: true, message: "Booking deleted" });
  });
});

// =============================
// 📡 SOCKET.IO
// =============================
io.on("connection", (socket) => {
  console.log("🟢 Client connected:", socket.id);
  socket.on("disconnect", () => console.log("🔴 Client disconnected:", socket.id));
});

// =========================
// CART & ORDERS
// =========================
app.get("/api/cart/orders/:buyer", (req, res) => {
  const buyer = req.params.buyer;
  const sql = `
    SELECT 
      id,
      buyer_name AS buyerName,
      food_name,
      quantity,
      total,
      status,
      prepStart,
      prepFinish,
      created_at AS createdAt
    FROM orders
    WHERE buyer_name = ?
    ORDER BY id DESC
  `;
  db.query(sql, [buyer], (err, rows) => {
    if (err) return res.status(500).json({ success: false, error: err.message });
    res.json({ success: true, orders: rows });
  });
});

// POST confirm cart → pending
app.post("/api/cart/confirm", (req, res) => {
  const { buyerName, items, paymentMethod } = req.body;
  if (!items?.length) return res.status(400).json({ success: false, message: "Empty cart" });

  // First, get user ID from username to link payment
  db.query("SELECT id FROM users WHERE username = ?", [buyerName], (err, userResults) => {
    if (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
    
    const userId = userResults.length > 0 ? userResults[0].id : null;
    
    const values = items.map(i => [
      buyerName,
      i.name,
      i.quantity,
      i.price * i.quantity,
      "pending",
      new Date()
    ]);

    const sql = `
      INSERT INTO orders 
        (buyer_name, food_name, quantity, total, status, created_at) 
      VALUES ?
    `;
    
    db.query(sql, [values], (err, result) => {
      if (err) return res.status(500).json({ success: false, error: err.message });
      
      // If we have a user ID, create a payment record
      if (userId) {
        const orderId = result.insertId;
        const totalAmount = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
        
        db.query(
          "INSERT INTO payments (user_id, order_id, amount, payment_method, status, description) VALUES (?, ?, ?, ?, ?, ?)",
          [userId, orderId, totalAmount, paymentMethod || 'Cash', 'paid', `Payment for order #${orderId}`],
          (err) => {
            if (err) {
              console.error("Failed to create payment record:", err);
            }
          }
        );
      }
      
      res.json({ success: true, orderId: result.insertId });
    });
  });
});

// PATCH: Admin updates status + prep times
app.patch("/api/admin/orders/:id/status", (req, res) => {
  const { id } = req.params;
  const { status, prepStart, prepFinish } = req.body;

  if (!["preparing", "finished"].includes(status)) {
    return res.status(400).json({ success: false, message: "Invalid status" });
  }

  let sql, params;
  if (status === "preparing") {
    if (!prepStart || !prepFinish) {
      return res.status(400).json({ success: false, message: "prepStart and prepFinish required" });
    }
    sql = `UPDATE orders SET status=?, prepStart=?, prepFinish=? WHERE id=?`;
    params = [status, prepStart, prepFinish, id];
  } else {
    sql = `UPDATE orders SET status=? WHERE id=?`;
    params = [status, id];
  }

  db.query(sql, params, (err, result) => {
    if (err) return res.status(500).json({ success: false, error: err.message });
    if (result.affectedRows === 0) return res.status(404).json({ success: false, message: "Order not found" });
    res.json({ success: true, message: `Order ${status}` });
  });
});

// DELETE order
app.delete("/api/admin/orders/:id", (req, res) => {
  const { id } = req.params;
  db.query("DELETE FROM orders WHERE id=?", [id], (err, result) => {
    if (err) return res.status(500).json({ success: false, error: err.message });
    if (result.affectedRows === 0) return res.status(404).json({ success: false, message: "Not found" });
    res.json({ success: true, message: "Deleted" });
  });
});

// =========================
// AUTO DELETE PENDING ORDERS (older than 5 hours)
// =========================
setInterval(() => {
  const sql = `
    DELETE FROM orders 
    WHERE status = 'pending' 
      AND created_at <= DATE_SUB(NOW(), INTERVAL 5 HOUR)
  `;
  db.query(sql, (err, result) => {
    if (err) return console.error("Auto-delete failed:", err.message);
    if (result.affectedRows > 0)
      console.log(`Auto-deleted ${result.affectedRows} pending orders`);
  });
}, 60 * 60 * 1000); // every hour

// =========================
// ADMIN ORDERS ROUTES
// =========================
app.get("/api/admin/orders", (req, res) => {
  const sql = `
    SELECT 
      o.*,
      m.image AS food_image
    FROM orders o
    LEFT JOIN menu m ON o.food_name = m.name
    ORDER BY o.id DESC
  `;

  db.query(sql, (err, results) => {
    if (err) {
      console.error("Fetch orders error:", err);
      return res.status(500).json({ success: false, message: "Failed to fetch orders" });
    }

    const orders = results.map((o) => ({
      id: o.id,
      buyerName: o.buyer_name || "Guest",
      total: parseFloat(o.total) || 0,
      paymentMethod: o.payment_method || "N/A",
      orderType: o.order_type || "N/A",
      status: o.status || "pending",
      prepStart: o.prepStart,
      prepFinish: o.prepFinish,
      createdAt: o.created_at,
      items: [
        {
          id: o.id,
          name: o.food_name || "Unknown",
          quantity: parseInt(o.quantity) || 1,
          price: o.quantity ? (parseFloat(o.total) / parseInt(o.quantity)) : 0,
          currency: "RWF",
          image: o.food_image
            ? `http://localhost:5000/${o.food_image}`
            : "/images/default.png",
        },
      ],
    }));

    res.json({ success: true, orders });
  });
});

// -------------------------
// ORDER NOTIFICATIONS API
// -------------------------
app.get("/api/orders/notifications/:buyer_name", (req, res) => {
  const { buyer_name } = req.params;
  const sql = `
    SELECT id, buyer_name, food_name, quantity, total, status, created_at, is_read
    FROM orders
    WHERE status = 'Pending' AND buyer_name = ?
    ORDER BY created_at DESC
  `;
  db.query(sql, [buyer_name], (err, rows) => {
    if (err) return res.status(500).json({ error: "Database error" });
    const formatted = rows.map(n => ({
      id: n.id,
      type: "order",
      food_name: n.food_name,
      quantity: n.quantity,
      total: n.total,
      status: n.status,
      message: n.status === 'Pending' ? `Order for ${n.food_name} is pending.` : `Order for ${n.food_name} ${n.status}`,
      timestamp: n.created_at,
      read: n.is_read === 1
    }));
    res.json(formatted);
  });
});

// =============================
// 👤 USER PROFILE & PAYMENT ROUTES
// =============================

// Fetch user profile by ID
app.get("/api/users/profile/:id", (req, res) => {
  const userId = req.params.id;
  db.query("SELECT id, username, email, phone, profileImage, created_at FROM users WHERE id = ?", [userId], (err, results) => {
    if (err) {
      console.error("Failed to fetch user profile:", err);
      return res.status(500).json({ success: false, message: "Database error" });
    }
    if (results.length === 0) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    res.json({ success: true, user: results[0] });
  });
});

// Fetch user by email - NEW ENDPOINT
app.get("/api/users/by-email/:email", (req, res) => {
  const email = req.params.email;
  
  db.query("SELECT id, username, email, phone, profileImage, created_at FROM users WHERE email = ?", [email], (err, results) => {
    if (err) {
      console.error("Failed to fetch user by email:", err);
      return res.status(500).json({ success: false, message: "Database error" });
    }
    
    if (results.length === 0) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    
    res.json({ 
      success: true, 
      user: results[0] 
    });
  });
});

// Fetch payment history for a user
app.get("/api/payments/history/:userId", (req, res) => {
  const userId = req.params.userId;
  db.query("SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC", [userId], (err, results) => {
    if (err) {
      console.error("Failed to fetch payment history:", err);
      return res.status(500).json({ success: false, message: "Database error" });
    }
    res.json({ success: true, payments: results });
  });
});

// UPLOAD / UPDATE profile image
app.post("/api/users/upload-profile", profileUpload.single("profileImage"), (req, res) => {
  const { userId } = req.body;
  if (!req.file) return res.status(400).json({ success: false, message: "No file uploaded" });
  const imagePath = `/uploads/profiles/${req.file.filename}`;
  db.query("UPDATE users SET profileImage = ? WHERE id = ?", [imagePath, userId], (err) => {
    if (err) return res.status(500).json({ success: false, message: "Database error" });
    res.json({ success: true, profileImage: imagePath });
  });
});

// UPDATE USER PROFILE
app.put("/api/users/update-profile/:id", async (req, res) => {
  const userId = req.params.id;
  const { username, email, phone } = req.body;
  
  // Validate input
  if (!username || !email) {
    return res.status(400).json({ 
      success: false, 
      message: "Username and email are required" 
    });
  }
  
  try {
    // Check if email is already used by another user
    const [emailCheck] = await db.promise().query(
      "SELECT id FROM users WHERE email = ? AND id != ?", 
      [email, userId]
    );
    
    if (emailCheck.length > 0) {
      return res.status(400).json({ 
        success: false, 
        message: "Email is already in use by another account" 
      });
    }
    
    // Update user profile
    const [result] = await db.promise().query(
      "UPDATE users SET username = ?, email = ?, phone = ? WHERE id = ?",
      [username, email, phone, userId]
    );
    
    if (result.affectedRows === 0) {
      return res.status(404).json({ 
        success: false, 
        message: "User not found" 
      });
    }
    
    // Get updated user data
    const [updatedUser] = await db.promise().query(
      "SELECT id, username, email, phone, profileImage, created_at FROM users WHERE id = ?",
      [userId]
    );
    
    res.json({ 
      success: true, 
      message: "Profile updated successfully",
      user: updatedUser[0]
    });
  } catch (error) {
    console.error("Error updating profile:", error);
    res.status(500).json({ 
      success: false, 
      message: "Failed to update profile" 
    });
  }
});

// CHANGE PASSWORD
app.post("/api/users/change-password", async (req, res) => {
  const { userId, currentPassword, newPassword } = req.body;
  if (!userId || !currentPassword || !newPassword)
    return res.status(400).json({ success: false, message: "Missing fields" });

  db.query("SELECT password FROM users WHERE id = ?", [userId], async (err, results) => {
    if (err) return res.status(500).json({ success: false, message: "Database error" });
    if (!results.length) return res.status(404).json({ success: false, message: "User not found" });

    const match = await bcrypt.compare(currentPassword, results[0].password);
    if (!match) return res.status(400).json({ success: false, message: "Current password is incorrect" });

    const hashed = await bcrypt.hash(newPassword, 10);
    db.query("UPDATE users SET password = ? WHERE id = ?", [hashed, userId], (err) => {
      if (err) return res.status(500).json({ success: false, message: "Failed to update password" });
      res.json({ success: true, message: "Password updated successfully" });
    });
  });
});

// =============================
// 🚀 START SERVER
// =============================
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));