require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const nodemailer = require("nodemailer");

const app = express();
const contactStore = [];

const PORT = Number(process.env.PORT || 5002);
const HOST = process.env.HOST || "0.0.0.0";
const BASE_URL =
  process.env.BASE_URL || `http://localhost:${PORT}`;

const allowedOrigins = (process.env.FRONTEND_URL || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

/* =========================
   MIDDLEWARE
========================= */

app.use(
  cors({
    origin: allowedOrigins.length ? allowedOrigins : true,
  })
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

/* =========================
   UPLOADS FOLDER
========================= */

app.use("/uploads", express.static("uploads"));

if (!fs.existsSync("uploads")) {
  fs.mkdirSync("uploads");
}

/* =========================
   MULTER
========================= */

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, "uploads/");
  },
  filename: (req, file, cb) => {
    cb(null, Date.now() + path.extname(file.originalname));
  },
});

const upload = multer({ storage });

/* =========================
   DATABASE
========================= */

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
    })
  : new Pool({
      user: process.env.DB_USER || "postgres",
      host: process.env.DB_HOST || "localhost",
      database: process.env.DB_NAME || "postgres",
      password: process.env.DB_PASSWORD || "",
      port: Number(process.env.DB_PORT || 5432),
      ssl:
        process.env.DB_SSL === "true"
          ? { rejectUnauthorized: false }
          : false,
    });

const initDatabase = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS contact (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      message TEXT,
      resume TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
};

/* =========================
   MAIL CONFIG
========================= */

const ADMIN_EMAIL =
  process.env.ADMIN_EMAIL ||
  "contactus@majestyglobaltechnologies.com";

const transporter = nodemailer.createTransport({
  service: process.env.SMTP_SERVICE || "gmail",
  auth: {
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || "",
  },
});

/* =========================
   HELPERS
========================= */

async function persistContact(payload) {
  try {
    await pool.query(
      `
      INSERT INTO contact
      (
        name,
        email,
        phone,
        message,
        resume
      )
      VALUES ($1,$2,$3,$4,$5)
      `,
      [
        payload.name,
        payload.email,
        payload.phone,
        payload.message,
        payload.file,
      ]
    );

    return { stored: "database" };
  } catch (error) {
    console.warn(
      "Database unavailable; falling back to in-memory contact storage.",
      error.message
    );

    contactStore.push({
      ...payload,
      createdAt: new Date().toISOString(),
    });

    return { stored: "memory" };
  }
}

async function sendMailSafe(message) {
  try {
    await transporter.sendMail(message);
    return true;
  } catch (error) {
    console.warn("Mail delivery failed.", error.message);
    return false;
  }
}

/* =========================
   ADMIN LOGIN
========================= */

app.post("/api/admin/login", (req, res) => {
  const { email, password } = req.body;

  if (
    email === (process.env.ADMIN_LOGIN_EMAIL || "admin@gmail.com") &&
    password === (process.env.ADMIN_LOGIN_PASSWORD || "1234")
  ) {
    return res.json({
      success: true,
      token: "admin-token",
    });
  }

  res.status(401).json({
    success: false,
  });
});

/* =========================
   CONTACT FORM
========================= */

app.post("/api/contact", upload.single("resume"), async (req, res) => {
  try {
    const { name, email, phone, message } = req.body;
    const file = req.file ? req.file.filename : null;

    const persistResult = await persistContact({
      name,
      email,
      phone,
      message,
      file,
    });

    const adminMailSent = await sendMailSafe({
      from: process.env.SMTP_USER || "no-reply@example.com",
      to: ADMIN_EMAIL,
      subject: "New Contact Form Submission",
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 650px; margin: auto; padding: 30px;">
          <h2 style="color:#2563eb;">New Contact Received</h2>
          <p><b>Name:</b> ${name}</p>
          <p><b>Email:</b> ${email}</p>
          <p><b>Phone:</b> ${phone}</p>
          <p><b>Message:</b> ${message}</p>
          ${
            file
              ? `<p><a href="${BASE_URL}/uploads/${file}">Download Resume</a></p>`
              : "<p>No Resume Uploaded</p>"
          }
        </div>
      `,
    });

    const autoReplySent = await sendMailSafe({
      from: process.env.SMTP_USER || "no-reply@example.com",
      to: email,
      subject: "Thank You For Contacting Us",
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto; padding: 30px;">
          <h2 style="color:#2563eb;">Hello ${name}</h2>
          <p>Thank you for your interest. We will reach you soon!</p>
          <p>Thanks,<br /><b>MGT Admin</b></p>
        </div>
      `,
    });

    res.json({
      success: true,
      storage: persistResult.stored,
      adminMailSent,
      autoReplySent,
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({
      success: false,
    });
  }
});

/* =========================
   GET CONTACTS
========================= */

app.get("/api/contacts", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT *
      FROM contact
      ORDER BY id DESC
    `);

    res.json(result.rows);
  } catch (err) {
    console.warn(
      "Database unavailable while reading contacts; returning in-memory queue.",
      err.message
    );

    res.json(contactStore);
  }
});

/* =========================
   DOWNLOAD FILE
========================= */

app.get("/api/download/:file", (req, res) => {
  const filePath = path.join(__dirname, "uploads", req.params.file);
  res.download(filePath);
});

/* =========================
   DELETE CONTACT
========================= */

app.delete("/api/contact/:id", async (req, res) => {
  try {
    await pool.query(
      `
      DELETE FROM contact
      WHERE id=$1
      `,
      [req.params.id]
    );

    res.json({
      success: true,
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({
      success: false,
    });
  }
});

/* =========================
   HEALTH CHECK
========================= */

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({
      success: true,
      baseUrl: BASE_URL,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: "Database connection failed",
    });
  }
});

/* =========================
   SERVER
========================= */

initDatabase()
  .then(() => {
    app.listen(PORT, HOST, () => {
      console.log("Database ready");
      console.log("Server running");
      console.log(BASE_URL);
    }).on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        console.error(
          `Port ${PORT} is already in use. Stop the other app or run: PORT=${PORT} node server.js`
        );
      } else {
        console.error(err);
      }

      process.exit(1);
    });
  })
  .catch((err) => {
    console.error("Database init failed:", err.message);
    process.exit(1);
  });
