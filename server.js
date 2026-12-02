// server.ts
import express from "express";
import crypto3 from "node:crypto";
import path2 from "node:path";
import fs2 from "node:fs";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";

// src/server/db.ts
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
var DATA_DIR = path.resolve(process.cwd(), "data");
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
var DB_PATH = path.join(DATA_DIR, "ironpeak_gym.db");
var db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}
function todayISO() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
}
function addDaysISO(baseDateStr, days) {
  const d = /* @__PURE__ */ new Date(`${baseDateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function nowTimeHHMM() {
  const now = /* @__PURE__ */ new Date();
  return now.toTimeString().slice(0, 5);
}
function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'trainer', 'member')),
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS membership_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      duration_days INTEGER NOT NULL,
      price REAL NOT NULL,
      benefits TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS trainers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      specialization TEXT NOT NULL,
      experience_years INTEGER NOT NULL DEFAULT 1,
      salary REAL NOT NULL DEFAULT 0,
      bio TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      member_code TEXT NOT NULL UNIQUE,
      age INTEGER NOT NULL DEFAULT 25,
      gender TEXT NOT NULL DEFAULT 'Other' CHECK(gender IN ('Male', 'Female', 'Other')),
      address TEXT NOT NULL DEFAULT '',
      joining_date TEXT NOT NULL,
      trainer_id INTEGER REFERENCES trainers(id) ON DELETE SET NULL,
      plan_id INTEGER REFERENCES membership_plans(id) ON DELETE SET NULL,
      membership_start_date TEXT,
      membership_end_date TEXT,
      membership_status TEXT NOT NULL DEFAULT 'Pending' CHECK(membership_status IN ('Active', 'Expired', 'Pending')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      plan_id INTEGER REFERENCES membership_plans(id) ON DELETE SET NULL,
      amount REAL NOT NULL,
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK(payment_method IN ('Cash', 'UPI', 'Card')),
      transaction_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Completed')),
      confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      confirmed_at TEXT,
      receipt_number TEXT NOT NULL UNIQUE,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS workout_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      trainer_id INTEGER NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      exercise_name TEXT NOT NULL,
      sets INTEGER NOT NULL DEFAULT 3,
      repetitions TEXT NOT NULL DEFAULT '10-12',
      duration_minutes INTEGER NOT NULL DEFAULT 45,
      rest_seconds INTEGER NOT NULL DEFAULT 60,
      schedule_day TEXT NOT NULL DEFAULT 'Monday',
      is_completed INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS diet_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      trainer_id INTEGER NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
      meal_category TEXT NOT NULL CHECK(meal_category IN ('Breakfast', 'Lunch', 'Dinner', 'Snacks')),
      meal_name TEXT NOT NULL,
      food_items TEXT NOT NULL,
      quantity TEXT NOT NULL,
      calories INTEGER NOT NULL DEFAULT 0,
      protein_grams REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      check_in_time TEXT NOT NULL,
      check_out_time TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(member_id, date)
    );

    CREATE TABLE IF NOT EXISTS fitness_progress (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      recorded_date TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      height_cm REAL NOT NULL,
      bmi REAL NOT NULL,
      body_fat_pct REAL,
      chest_cm REAL,
      waist_cm REAL,
      arm_cm REAL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general' CHECK(category IN ('membership', 'payment', 'workout', 'diet', 'general')),
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}
function syncMembershipStatusesAndNotify() {
  const today = todayISO();
  const in7Days = addDaysISO(today, 7);
  const expiredMembers = db.prepare(
    `SELECT m.id, m.user_id, m.membership_end_date, u.full_name
       FROM members m
       JOIN users u ON u.id = m.user_id
       WHERE m.membership_status = 'Active' AND m.membership_end_date IS NOT NULL AND m.membership_end_date < ?`
  ).all(today);
  for (const m of expiredMembers) {
    db.prepare(`UPDATE members SET membership_status = 'Expired' WHERE id = ?`).run(m.id);
    const title = "Membership Expired";
    const exists = db.prepare(`SELECT id FROM notifications WHERE user_id = ? AND title = ? AND date(created_at) = date('now')`).get(m.user_id, title);
    if (!exists) {
      db.prepare(
        `INSERT INTO notifications (user_id, title, message, category) VALUES (?, ?, ?, 'membership')`
      ).run(
        m.user_id,
        title,
        `Your gym membership expired on ${m.membership_end_date}. Please contact the front desk or renew your plan to continue access.`
      );
    }
  }
  const expiringSoon = db.prepare(
    `SELECT m.id, m.user_id, m.membership_end_date, p.name as plan_name
       FROM members m
       LEFT JOIN membership_plans p ON p.id = m.plan_id
       WHERE m.membership_status = 'Active'
         AND m.membership_end_date IS NOT NULL
         AND m.membership_end_date >= ?
         AND m.membership_end_date <= ?`
  ).all(today, in7Days);
  for (const m of expiringSoon) {
    const title = "Membership Expiring Soon";
    const exists = db.prepare(`SELECT id FROM notifications WHERE user_id = ? AND title = ? AND created_at >= datetime('now', '-7 days')`).get(m.user_id, title);
    if (!exists) {
      db.prepare(
        `INSERT INTO notifications (user_id, title, message, category) VALUES (?, ?, ?, 'membership')`
      ).run(
        m.user_id,
        title,
        `Your ${m.plan_name ?? "gym"} membership expires on ${m.membership_end_date}. Renew early to avoid interruption.`
      );
    }
  }
}
function seedDatabaseIfEmpty() {
  const row = db.prepare(`SELECT COUNT(*) as cnt FROM users`).get();
  if (row.cnt > 0) return;
  const today = todayISO();
  const insertUser = db.prepare(
    `INSERT INTO users (email, username, password_hash, role, full_name, phone, avatar_url) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const adminRes = insertUser.run(
    "admin@ironpeak.gym",
    "admin",
    hashPassword("Admin@123"),
    "admin",
    "Daniel Mercer",
    "555-0100",
    "/src/assets/images/avatar_admin_director_1795926727704.jpg"
  );
  const adminUserId = Number(adminRes.lastInsertRowid);
  const trainer1Res = insertUser.run(
    "trainer@ironpeak.gym",
    "elena.jenkins",
    hashPassword("Trainer@123"),
    "trainer",
    "Elena Jenkins",
    "555-0112",
    "/src/assets/images/avatar_head_trainer_1795926727410.jpg"
  );
  const trainer2Res = insertUser.run(
    "marcus.vance@ironpeak.gym",
    "marcus.vance",
    hashPassword("Trainer@123"),
    "trainer",
    "Marcus Vance",
    "555-0118",
    ""
  );
  const trainer3Res = insertUser.run(
    "priya.nair@ironpeak.gym",
    "priya.nair",
    hashPassword("Trainer@123"),
    "trainer",
    "Priya Nair",
    "555-0124",
    ""
  );
  const insertTrainer = db.prepare(
    `INSERT INTO trainers (user_id, specialization, experience_years, salary, bio) VALUES (?, ?, ?, ?, ?)`
  );
  const t1 = Number(
    insertTrainer.run(
      Number(trainer1Res.lastInsertRowid),
      "Strength & Conditioning",
      8,
      6200,
      "NSCA certified coach focused on barbell mechanics, Olympic lifts, and athletic power."
    ).lastInsertRowid
  );
  const t2 = Number(
    insertTrainer.run(
      Number(trainer2Res.lastInsertRowid),
      "Hypertrophy & Sports Nutrition",
      6,
      5400,
      "Specialist in structured body recomposition, progressive overload, and macro planning."
    ).lastInsertRowid
  );
  const t3 = Number(
    insertTrainer.run(
      Number(trainer3Res.lastInsertRowid),
      "Mobility & Functional Conditioning",
      5,
      4900,
      "Focused on endurance conditioning, core stability, and injury-preventive mobility."
    ).lastInsertRowid
  );
  const insertPlan = db.prepare(
    `INSERT INTO membership_plans (name, duration_days, price, benefits) VALUES (?, ?, ?, ?)`
  );
  const pMonthly = Number(
    insertPlan.run(
      "Monthly",
      30,
      59,
      "Full gym floor access, Locker room & showers, 1 baseline fitness assessment"
    ).lastInsertRowid
  );
  const pQuarterly = Number(
    insertPlan.run(
      "Quarterly",
      90,
      159,
      "Full gym floor access, 2 trainer check-ins, Custom workout split, Body composition tracking"
    ).lastInsertRowid
  );
  const pHalfYearly = Number(
    insertPlan.run(
      "Half-Yearly",
      180,
      289,
      "Unlimited floor & turf access, Bi-weekly trainer coaching, Custom workout & diet plans, Priority booking"
    ).lastInsertRowid
  );
  const pYearly = Number(
    insertPlan.run(
      "Yearly",
      365,
      499,
      "All-access pass, Dedicated personal trainer, Weekly nutrition & progress reviews, Guest passes (2/month)"
    ).lastInsertRowid
  );
  const sampleMembers = [
    {
      email: "member@ironpeak.gym",
      username: "sophia.chen",
      name: "Sophia Chen",
      phone: "555-0201",
      avatar: "/src/assets/images/avatar_gym_member_1795926727987.jpg",
      code: "MEM-1001",
      age: 27,
      gender: "Female",
      address: "412 Oakridge Ave, Apt 4B",
      joining: addDaysISO(today, -120),
      trainerId: t1,
      planId: pYearly,
      start: addDaysISO(today, -120),
      end: addDaysISO(today, 245),
      status: "Active"
    },
    {
      email: "liam.okafor@ironpeak.gym",
      username: "liam.okafor",
      name: "Liam Okafor",
      phone: "555-0202",
      avatar: "",
      code: "MEM-1002",
      age: 31,
      gender: "Male",
      address: "89 Harbor St, Suite 12",
      joining: addDaysISO(today, -86),
      trainerId: t1,
      planId: pQuarterly,
      start: addDaysISO(today, -86),
      end: addDaysISO(today, 4),
      // expiring in 4 days
      status: "Active"
    },
    {
      email: "noah.patel@ironpeak.gym",
      username: "noah.patel",
      name: "Noah Patel",
      phone: "555-0203",
      avatar: "",
      code: "MEM-1003",
      age: 24,
      gender: "Male",
      address: "720 Pineview Ln",
      joining: addDaysISO(today, -45),
      trainerId: t2,
      planId: pHalfYearly,
      start: addDaysISO(today, -45),
      end: addDaysISO(today, 135),
      status: "Active"
    },
    {
      email: "maya.lin@ironpeak.gym",
      username: "maya.lin",
      name: "Maya Lin",
      phone: "555-0204",
      avatar: "",
      code: "MEM-1004",
      age: 29,
      gender: "Female",
      address: "15 Cedar Court",
      joining: addDaysISO(today, -40),
      trainerId: t1,
      planId: pMonthly,
      start: addDaysISO(today, -40),
      end: addDaysISO(today, -10),
      // expired
      status: "Expired"
    },
    {
      email: "ethan.brooks@ironpeak.gym",
      username: "ethan.brooks",
      name: "Ethan Brooks",
      phone: "555-0205",
      avatar: "",
      code: "MEM-1005",
      age: 35,
      gender: "Male",
      address: "301 Maple Boulevard",
      joining: addDaysISO(today, -2),
      trainerId: t3,
      planId: pQuarterly,
      start: null,
      end: null,
      status: "Pending"
    },
    {
      email: "chloe.santos@ironpeak.gym",
      username: "chloe.santos",
      name: "Chloe Santos",
      phone: "555-0206",
      avatar: "",
      code: "MEM-1006",
      age: 26,
      gender: "Female",
      address: "98 Elm Street",
      joining: addDaysISO(today, -25),
      trainerId: t2,
      planId: pMonthly,
      start: addDaysISO(today, -25),
      end: addDaysISO(today, 5),
      // expiring in 5 days
      status: "Active"
    }
  ];
  const insertMember = db.prepare(
    `INSERT INTO members (user_id, member_code, age, gender, address, joining_date, trainer_id, plan_id, membership_start_date, membership_end_date, membership_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const memberIds = [];
  const memberUserIds = [];
  for (const m of sampleMembers) {
    const uRes = insertUser.run(
      m.email,
      m.username,
      hashPassword("Member@123"),
      "member",
      m.name,
      m.phone,
      m.avatar
    );
    const uid = Number(uRes.lastInsertRowid);
    const mRes = insertMember.run(
      uid,
      m.code,
      m.age,
      m.gender,
      m.address,
      m.joining,
      m.trainerId,
      m.planId,
      m.start,
      m.end,
      m.status
    );
    memberUserIds.push(uid);
    memberIds.push(Number(mRes.lastInsertRowid));
  }
  const insertPayment = db.prepare(
    `INSERT INTO payments (member_id, plan_id, amount, payment_date, payment_method, transaction_id, status, confirmed_by, confirmed_at, receipt_number, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertPayment.run(memberIds[0], pYearly, 499, addDaysISO(today, -120), "Card", "TXN-984120", "Completed", adminUserId, addDaysISO(today, -120) + "T09:15:00Z", "RCP-2026-0001", "Annual upfront payment");
  insertPayment.run(memberIds[1], pQuarterly, 159, addDaysISO(today, -86), "UPI", "UPI-442190", "Completed", adminUserId, addDaysISO(today, -86) + "T11:20:00Z", "RCP-2026-0002", "Quarterly renewal");
  insertPayment.run(memberIds[2], pHalfYearly, 289, addDaysISO(today, -45), "Card", "TXN-991043", "Completed", adminUserId, addDaysISO(today, -45) + "T16:40:00Z", "RCP-2026-0003", "Half-yearly enrollment");
  insertPayment.run(memberIds[3], pMonthly, 59, addDaysISO(today, -40), "Cash", "CASH-0018", "Completed", adminUserId, addDaysISO(today, -40) + "T10:05:00Z", "RCP-2026-0004", "Initial monthly fee");
  insertPayment.run(memberIds[4], pQuarterly, 159, addDaysISO(today, -1), "UPI", "UPI-882104", "Pending", null, null, "RCP-2026-0005", "Awaiting UPI settlement verification");
  insertPayment.run(memberIds[5], pMonthly, 59, addDaysISO(today, -25), "Card", "TXN-998812", "Completed", adminUserId, addDaysISO(today, -25) + "T14:10:00Z", "RCP-2026-0006", "Monthly card payment");
  const insertWorkout = db.prepare(
    `INSERT INTO workout_plans (member_id, trainer_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day, is_completed, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertWorkout.run(memberIds[0], t1, "Lower Body Strength Foundation", "Build posterior chain strength", "Barbell Back Squat", 4, "6-8", 25, 120, "Monday", 1, addDaysISO(today, -2) + "T08:30:00Z");
  insertWorkout.run(memberIds[0], t1, "Lower Body Strength Foundation", "Build posterior chain strength", "Romanian Deadlift", 3, "8-10", 20, 90, "Monday", 1, addDaysISO(today, -2) + "T08:50:00Z");
  insertWorkout.run(memberIds[0], t1, "Upper Body Push & Pull", "Upper body muscular endurance", "Incline Dumbbell Press", 4, "10-12", 20, 75, "Wednesday", 0, null);
  insertWorkout.run(memberIds[0], t1, "Upper Body Push & Pull", "Upper body muscular endurance", "Weighted Pull-Ups / Lat Pulldown", 4, "8-10", 20, 90, "Wednesday", 0, null);
  insertWorkout.run(memberIds[1], t1, "Athletic Power Split", "Explosive strength & conditioning", "Trap Bar Deadlift", 5, "5", 30, 120, "Tuesday", 1, addDaysISO(today, -1) + "T18:10:00Z");
  insertWorkout.run(memberIds[1], t1, "Athletic Power Split", "Explosive strength & conditioning", "Overhead Barbell Press", 4, "6-8", 20, 90, "Thursday", 0, null);
  insertWorkout.run(memberIds[2], t2, "Hypertrophy Upper/Lower", "Lean muscle gain", "Flat Barbell Bench Press", 4, "8-10", 25, 90, "Monday", 0, null);
  const insertDiet = db.prepare(
    `INSERT INTO diet_plans (member_id, trainer_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertDiet.run(memberIds[0], t1, "Breakfast", "High-Protein Oats & Berries", "Rolled oats, whey isolate, blueberries, chia seeds", "1 bowl (320g)", 460, 36, "Consume 60-90 mins before morning lift");
  insertDiet.run(memberIds[0], t1, "Lunch", "Grilled Chicken Quinoa Bowl", "Chicken breast, quinoa, roasted broccoli, olive oil", "420g plate", 590, 48, "Add sea salt for electrolyte balance");
  insertDiet.run(memberIds[0], t1, "Snacks", "Greek Yogurt & Almonds", "Plain 2% Greek yogurt, raw almonds", "200g + 20g nuts", 290, 22, "Afternoon recovery snack");
  insertDiet.run(memberIds[0], t1, "Dinner", "Wild Salmon & Sweet Potato", "Baked salmon fillet, sweet potato mash, asparagus", "380g plate", 560, 42, "Light dinner at least 2 hours before sleep");
  insertDiet.run(memberIds[1], t1, "Breakfast", "Egg White & Avocado Toast", "4 eggs (2 whole, 2 whites), sourdough, avocado", "2 slices + eggs", 510, 34, "High-satiety morning meal");
  insertDiet.run(memberIds[1], t1, "Lunch", "Lean Beef Stir-Fry", "Sirloin strips, jasmine rice, bell peppers", "450g bowl", 670, 52, "Post-training glycogen replenishment");
  const insertAttendance = db.prepare(
    `INSERT INTO attendance (member_id, date, check_in_time, check_out_time, notes) VALUES (?, ?, ?, ?, ?)`
  );
  const recentOffsets = [-9, -7, -6, -4, -3, -1];
  for (const offset of recentOffsets) {
    insertAttendance.run(memberIds[0], addDaysISO(today, offset), "07:15", "08:30", "Morning strength session");
    if (offset % 2 !== 0) {
      insertAttendance.run(memberIds[1], addDaysISO(today, offset), "17:45", "19:00", "Evening conditioning");
    }
    if (offset > -7) {
      insertAttendance.run(memberIds[2], addDaysISO(today, offset), "18:10", "19:20", "Hypertrophy split");
    }
  }
  insertAttendance.run(memberIds[1], today, "06:50", "08:05", "Early barbell session");
  insertAttendance.run(memberIds[2], today, "08:15", null, "Currently checked in");
  const insertProgress = db.prepare(
    `INSERT INTO fitness_progress (member_id, recorded_date, weight_kg, height_cm, bmi, body_fat_pct, chest_cm, waist_cm, arm_cm, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const sophiaHistory = [
    { offset: -115, weight: 67.4, height: 166, bf: 24.5, chest: 90, waist: 75, arm: 28.5, note: "Initial onboarding assessment" },
    { offset: -85, weight: 65.8, height: 166, bf: 23.2, chest: 89.5, waist: 73, arm: 28.8, note: "Month 1 strength block" },
    { offset: -55, weight: 64.1, height: 166, bf: 21.8, chest: 89.5, waist: 71.5, arm: 29.1, note: "Consistent calorie & protein target" },
    { offset: -25, weight: 62.9, height: 166, bf: 20.6, chest: 89, waist: 70, arm: 29.4, note: "Improved squat 1RM by 12kg" },
    { offset: -3, weight: 62.2, height: 166, bf: 19.9, chest: 89, waist: 69.2, arm: 29.6, note: "Current baseline check" }
  ];
  for (const h of sophiaHistory) {
    const bmi = Number((h.weight / Math.pow(h.height / 100, 2)).toFixed(1));
    insertProgress.run(memberIds[0], addDaysISO(today, h.offset), h.weight, h.height, bmi, h.bf, h.chest, h.waist, h.arm, h.note);
  }
  const liamHistory = [
    { offset: -80, weight: 88.5, height: 181, bf: 20.4, chest: 104, waist: 88, arm: 36, note: "Baseline intake" },
    { offset: -40, weight: 86.2, height: 181, bf: 18.6, chest: 105, waist: 85, arm: 36.5, note: "Mid-quarter check-in" },
    { offset: -5, weight: 84.9, height: 181, bf: 17.5, chest: 105.5, waist: 83.5, arm: 37, note: "Strength & conditioning progress" }
  ];
  for (const h of liamHistory) {
    const bmi = Number((h.weight / Math.pow(h.height / 100, 2)).toFixed(1));
    insertProgress.run(memberIds[1], addDaysISO(today, h.offset), h.weight, h.height, bmi, h.bf, h.chest, h.waist, h.arm, h.note);
  }
  const insertNotif = db.prepare(
    `INSERT INTO notifications (user_id, title, message, category, is_read) VALUES (?, ?, ?, ?, ?)`
  );
  insertNotif.run(memberUserIds[0], "Payment Confirmed", "Your payment of $499.00 (Receipt RCP-2026-0001) for Yearly plan is confirmed.", "payment", 1);
  insertNotif.run(memberUserIds[0], "New Workout Plan Assigned", 'Coach Elena Jenkins assigned "Upper Body Push & Pull" to your weekly schedule.', "workout", 0);
  insertNotif.run(memberUserIds[0], "Diet Plan Updated", "Coach Elena Jenkins updated your Breakfast, Lunch, Snacks, and Dinner targets.", "diet", 0);
  insertNotif.run(memberUserIds[4], "Payment Pending Verification", "Your UPI payment of $159.00 (UPI-882104) is awaiting admin confirmation.", "payment", 0);
  syncMembershipStatusesAndNotify();
}

// src/server/auth.ts
import crypto2 from "node:crypto";
function hashToken(token) {
  return crypto2.createHash("sha256").update(token).digest("hex");
}
function createSession(userId) {
  const rawToken = crypto2.randomBytes(32).toString("hex");
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1e3).toISOString();
  db.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)`).run(
    userId,
    tokenHash,
    expiresAt
  );
  return rawToken;
}
function deleteSession(tokenHash) {
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}
function getAuthUserById(userId) {
  const row = db.prepare(
    `SELECT u.id, u.email, u.username, u.role, u.full_name, u.phone, u.avatar_url, u.is_active,
              t.id as trainer_id, m.id as member_id
       FROM users u
       LEFT JOIN trainers t ON t.user_id = u.id
       LEFT JOIN members m ON m.user_id = u.id
       WHERE u.id = ? AND u.is_active = 1`
  ).get(userId);
  return row ?? null;
}
function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required. Please sign in." });
    return;
  }
  const rawToken = header.slice("Bearer ".length).trim();
  if (!rawToken) {
    res.status(401).json({ error: "Invalid authentication token." });
    return;
  }
  const tokenHash = hashToken(rawToken);
  const sessionRow = db.prepare(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`).get(tokenHash);
  if (!sessionRow) {
    res.status(401).json({ error: "Session expired or invalid. Please sign in again." });
    return;
  }
  if (new Date(sessionRow.expires_at).getTime() < Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    res.status(401).json({ error: "Session expired. Please sign in again." });
    return;
  }
  const user = getAuthUserById(sessionRow.user_id);
  if (!user) {
    res.status(401).json({ error: "User account not found or inactive." });
    return;
  }
  req.user = user;
  req.sessionTokenHash = tokenHash;
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "You do not have permission to perform this action." });
      return;
    }
    next();
  };
}

// server.ts
dotenv.config();
initSchema();
seedDatabaseIfEmpty();
var app = express();
app.use(express.json({ limit: "1mb" }));
function parsePositiveInt(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}
function generateReceiptNumber() {
  const yr = (/* @__PURE__ */ new Date()).getFullYear();
  const suffix = crypto3.randomInt(1e3, 9999);
  const stamp = Date.now().toString().slice(-4);
  return `RCP-${yr}-${stamp}${suffix}`;
}
function generateMemberCode() {
  const row = db.prepare(`SELECT COALESCE(MAX(id), 0) + 1001 as next_num FROM members`).get();
  return `MEM-${row.next_num}`;
}
function createNotification(userId, title, message, category) {
  db.prepare(`INSERT INTO notifications (user_id, title, message, category) VALUES (?, ?, ?, ?)`).run(
    userId,
    title,
    message,
    category
  );
}
app.post("/api/auth/register", (req, res) => {
  try {
    const {
      full_name,
      email,
      username,
      password,
      phone,
      age,
      gender,
      address
    } = req.body ?? {};
    if (!full_name || !email || !password) {
      res.status(400).json({ error: "Full name, email, and password are required." });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanName = String(full_name).trim();
    const cleanUsername = String(username || cleanEmail.split("@")[0]).trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
    const rawPassword = String(password);
    if (rawPassword.length < 6) {
      res.status(400).json({ error: "Password must be at least 6 characters long." });
      return;
    }
    const existing = db.prepare(`SELECT id FROM users WHERE email = ? OR username = ?`).get(cleanEmail, cleanUsername);
    if (existing) {
      res.status(409).json({ error: "An account with this email or username already exists." });
      return;
    }
    const cleanPhone = String(phone || "").trim();
    const cleanAge = Math.max(14, Math.min(100, Number(age) || 25));
    const cleanGender = ["Male", "Female", "Other"].includes(gender) ? gender : "Other";
    const cleanAddress = String(address || "").trim();
    db.exec("BEGIN");
    try {
      const userRes = db.prepare(
        `INSERT INTO users (email, username, password_hash, role, full_name, phone) VALUES (?, ?, ?, 'member', ?, ?)`
      ).run(cleanEmail, cleanUsername, hashPassword(rawPassword), cleanName, cleanPhone);
      const userId = Number(userRes.lastInsertRowid);
      const memberCode = generateMemberCode();
      db.prepare(
        `INSERT INTO members (user_id, member_code, age, gender, address, joining_date, membership_status)
         VALUES (?, ?, ?, ?, ?, ?, 'Pending')`
      ).run(userId, memberCode, cleanAge, cleanGender, cleanAddress, todayISO());
      createNotification(
        userId,
        "Welcome to IronPeak Gym",
        `Your member account (${memberCode}) is registered. Visit the front desk or select a membership plan to activate full access.`,
        "general"
      );
      db.exec("COMMIT");
      const token = createSession(userId);
      const user = getAuthUserById(userId);
      res.status(201).json({ token, user });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Register error:", err);
    res.status(500).json({ error: "Unable to complete registration." });
  }
});
app.post("/api/auth/login", (req, res) => {
  try {
    const { identifier, password } = req.body ?? {};
    if (!identifier || !password) {
      res.status(400).json({ error: "Email/username and password are required." });
      return;
    }
    const cleanId = String(identifier).trim().toLowerCase();
    const userRow = db.prepare(`SELECT id, password_hash, is_active FROM users WHERE lower(email) = ? OR lower(username) = ?`).get(cleanId, cleanId);
    if (!userRow || !userRow.is_active || !verifyPassword(String(password), userRow.password_hash)) {
      res.status(401).json({ error: "Invalid credentials. Please check your email/username and password." });
      return;
    }
    syncMembershipStatusesAndNotify();
    const token = createSession(userRow.id);
    const user = getAuthUserById(userRow.id);
    res.json({ token, user });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Authentication failed." });
  }
});
app.post("/api/auth/logout", requireAuth, (req, res) => {
  if (req.sessionTokenHash) {
    deleteSession(req.sessionTokenHash);
  }
  res.json({ ok: true });
});
app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});
app.patch("/api/auth/profile", requireAuth, (req, res) => {
  try {
    const user = req.user;
    const { full_name, phone, age, gender, address, specialization, bio } = req.body ?? {};
    if (!full_name || String(full_name).trim().length < 2) {
      res.status(400).json({ error: "Full name is required." });
      return;
    }
    db.prepare(`UPDATE users SET full_name = ?, phone = ? WHERE id = ?`).run(
      String(full_name).trim(),
      String(phone || "").trim(),
      user.id
    );
    if (user.role === "member" && user.member_id) {
      const cleanAge = Math.max(14, Math.min(100, Number(age) || 25));
      const cleanGender = ["Male", "Female", "Other"].includes(gender) ? gender : "Other";
      db.prepare(`UPDATE members SET age = ?, gender = ?, address = ? WHERE id = ?`).run(
        cleanAge,
        cleanGender,
        String(address || "").trim(),
        user.member_id
      );
    }
    if (user.role === "trainer" && user.trainer_id) {
      if (specialization) {
        db.prepare(`UPDATE trainers SET specialization = ?, bio = ? WHERE id = ?`).run(
          String(specialization).trim(),
          String(bio || "").trim(),
          user.trainer_id
        );
      }
    }
    const updatedUser = getAuthUserById(user.id);
    res.json({ user: updatedUser });
  } catch (err) {
    console.error("Profile update error:", err);
    res.status(500).json({ error: "Failed to update profile." });
  }
});
app.post("/api/auth/change-password", requireAuth, (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: "Current password and new password are required." });
      return;
    }
    if (String(newPassword).length < 6) {
      res.status(400).json({ error: "New password must be at least 6 characters." });
      return;
    }
    const row = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(req.user.id);
    if (!verifyPassword(String(currentPassword), row.password_hash)) {
      res.status(400).json({ error: "Current password is incorrect." });
      return;
    }
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
      hashPassword(String(newPassword)),
      req.user.id
    );
    res.json({ message: "Password updated successfully." });
  } catch (err) {
    console.error("Change password error:", err);
    res.status(500).json({ error: "Failed to update password." });
  }
});
app.post("/api/auth/forgot-password", (req, res) => {
  try {
    const { email, phone } = req.body ?? {};
    if (!email || !phone) {
      res.status(400).json({ error: "Both registered email and phone number are required to verify identity." });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = String(phone).trim();
    const userRow = db.prepare(`SELECT id, phone, is_active FROM users WHERE lower(email) = ?`).get(cleanEmail);
    if (!userRow || !userRow.is_active || !userRow.phone || userRow.phone !== cleanPhone) {
      res.status(400).json({ error: "Email and registered phone number did not match an active account." });
      return;
    }
    const resetCode = String(crypto3.randomInt(1e5, 999999));
    const tokenHash = crypto3.createHash("sha256").update(resetCode).digest("hex");
    const expiresAt = new Date(Date.now() + 15 * 60 * 1e3).toISOString();
    db.prepare(`UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0`).run(userRow.id);
    db.prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)`
    ).run(userRow.id, tokenHash, expiresAt);
    res.json({
      message: "Identity verified. Use the one-time reset code below within 15 minutes.",
      resetCode
    });
  } catch (err) {
    console.error("Forgot password error:", err);
    res.status(500).json({ error: "Unable to process password reset request." });
  }
});
app.post("/api/auth/reset-password", (req, res) => {
  try {
    const { email, resetCode, newPassword } = req.body ?? {};
    if (!email || !resetCode || !newPassword) {
      res.status(400).json({ error: "Email, reset code, and new password are required." });
      return;
    }
    if (String(newPassword).length < 6) {
      res.status(400).json({ error: "New password must be at least 6 characters." });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const userRow = db.prepare(`SELECT id FROM users WHERE lower(email) = ?`).get(cleanEmail);
    if (!userRow) {
      res.status(400).json({ error: "Invalid email or reset code." });
      return;
    }
    const tokenHash = crypto3.createHash("sha256").update(String(resetCode).trim()).digest("hex");
    const tokenRow = db.prepare(
      `SELECT id, expires_at, used FROM password_reset_tokens
         WHERE user_id = ? AND token_hash = ? AND used = 0
         ORDER BY id DESC LIMIT 1`
    ).get(userRow.id, tokenHash);
    if (!tokenRow || new Date(tokenRow.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: "Reset code is invalid or expired." });
      return;
    }
    db.exec("BEGIN");
    try {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
        hashPassword(String(newPassword)),
        userRow.id
      );
      db.prepare(`UPDATE password_reset_tokens SET used = 1 WHERE id = ?`).run(tokenRow.id);
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userRow.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    res.json({ message: "Password reset successfully. You can now sign in with your new password." });
  } catch (err) {
    console.error("Reset password error:", err);
    res.status(500).json({ error: "Unable to reset password." });
  }
});
app.get("/api/dashboard/admin", requireAuth, requireRole("admin"), (_req, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const today = todayISO();
    const in14Days = addDaysISO(today, 14);
    const counts = db.prepare(
      `SELECT
           COUNT(*) as totalMembers,
           SUM(CASE WHEN membership_status = 'Active' THEN 1 ELSE 0 END) as activeMembers,
           SUM(CASE WHEN membership_status = 'Expired' THEN 1 ELSE 0 END) as expiredMembers,
           SUM(CASE WHEN membership_status = 'Pending' THEN 1 ELSE 0 END) as pendingMembers
         FROM members`
    ).get();
    const trainerCount = db.prepare(`SELECT COUNT(*) as cnt FROM trainers`).get().cnt;
    const todayAttendance = db.prepare(`SELECT COUNT(*) as cnt FROM attendance WHERE date = ?`).get(today).cnt;
    const paymentStats = db.prepare(
      `SELECT
           COALESCE(SUM(CASE WHEN status = 'Completed' THEN amount ELSE 0 END), 0) as totalRevenue,
           COALESCE(SUM(CASE WHEN status = 'Pending' THEN amount ELSE 0 END), 0) as pendingAmount,
           SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) as pendingCount
         FROM payments`
    ).get();
    const upcomingExpirations = db.prepare(
      `SELECT m.id, m.member_code, u.full_name, u.email, u.phone,
                p.name as plan_name, m.membership_end_date, m.membership_status
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         WHERE m.membership_status = 'Active'
           AND m.membership_end_date IS NOT NULL
           AND m.membership_end_date BETWEEN ? AND ?
         ORDER BY m.membership_end_date ASC
         LIMIT 8`
    ).all(today, in14Days);
    const recentRegistrations = db.prepare(
      `SELECT m.id, m.member_code, u.full_name, u.email, m.joining_date, m.membership_status,
                p.name as plan_name
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         ORDER BY m.id DESC
         LIMIT 5`
    ).all();
    const recentPayments = db.prepare(
      `SELECT py.id, py.receipt_number, py.amount, py.payment_date, py.payment_method, py.status,
                u.full_name as member_name, m.member_code, p.name as plan_name
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         ORDER BY py.id DESC
         LIMIT 6`
    ).all();
    const attendanceSeries = [];
    for (let i = 6; i >= 0; i--) {
      const d = addDaysISO(today, -i);
      const r = db.prepare(`SELECT COUNT(*) as cnt FROM attendance WHERE date = ?`).get(d);
      attendanceSeries.push({ date: d, label: d.slice(5), count: r.cnt });
    }
    const revenueByMethod = db.prepare(
      `SELECT payment_method as method, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
         FROM payments
         WHERE status = 'Completed'
         GROUP BY payment_method`
    ).all();
    res.json({
      kpis: {
        totalMembers: counts.totalMembers || 0,
        activeMembers: counts.activeMembers || 0,
        expiredMembers: counts.expiredMembers || 0,
        pendingMembers: counts.pendingMembers || 0,
        totalTrainers: trainerCount,
        todayAttendance,
        totalRevenue: paymentStats.totalRevenue || 0,
        pendingPaymentsAmount: paymentStats.pendingAmount || 0,
        pendingPaymentsCount: paymentStats.pendingCount || 0
      },
      upcomingExpirations,
      recentRegistrations,
      recentPayments,
      attendanceSeries,
      revenueByMethod
    });
  } catch (err) {
    console.error("Admin dashboard error:", err);
    res.status(500).json({ error: "Failed to load admin dashboard." });
  }
});
app.get("/api/dashboard/trainer", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const today = todayISO();
    const in14Days = addDaysISO(today, 14);
    let trainerId = req.user.trainer_id;
    if (!trainerId && req.user.role === "admin" && req.query.trainerId) {
      trainerId = Number(req.query.trainerId);
    }
    const trainerProfile = trainerId ? db.prepare(
      `SELECT t.id, u.full_name, u.email, u.phone, u.avatar_url, t.specialization, t.experience_years, t.bio
             FROM trainers t JOIN users u ON u.id = t.user_id WHERE t.id = ?`
    ).get(trainerId) : null;
    if (!trainerProfile) {
      res.status(404).json({ error: "Trainer profile not found." });
      return;
    }
    const assignedMembers = db.prepare(
      `SELECT m.id, m.member_code, u.full_name, u.email, u.phone, m.age, m.gender,
                m.membership_status, m.membership_end_date, p.name as plan_name,
                (SELECT fp.weight_kg FROM fitness_progress fp WHERE fp.member_id = m.id ORDER BY fp.recorded_date DESC, fp.id DESC LIMIT 1) as latest_weight,
                (SELECT fp.bmi FROM fitness_progress fp WHERE fp.member_id = m.id ORDER BY fp.recorded_date DESC, fp.id DESC LIMIT 1) as latest_bmi
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         WHERE m.trainer_id = ?
         ORDER BY u.full_name ASC`
    ).all(trainerId);
    const todayAttendance = db.prepare(
      `SELECT a.id, a.member_id, a.date, a.check_in_time, a.check_out_time, u.full_name, m.member_code
         FROM attendance a
         JOIN members m ON m.id = a.member_id
         JOIN users u ON u.id = m.user_id
         WHERE m.trainer_id = ? AND a.date = ?
         ORDER BY a.check_in_time DESC`
    ).all(trainerId, today);
    const workoutCount = db.prepare(`SELECT COUNT(*) as cnt FROM workout_plans WHERE trainer_id = ?`).get(trainerId).cnt;
    const dietCount = db.prepare(`SELECT COUNT(*) as cnt FROM diet_plans WHERE trainer_id = ?`).get(trainerId).cnt;
    const upcomingExpirations = db.prepare(
      `SELECT m.id, m.member_code, u.full_name, p.name as plan_name, m.membership_end_date, m.membership_status
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         WHERE m.trainer_id = ?
           AND m.membership_end_date IS NOT NULL
           AND m.membership_end_date <= ?
         ORDER BY m.membership_end_date ASC`
    ).all(trainerId, in14Days);
    res.json({
      trainer: trainerProfile,
      kpis: {
        assignedMembers: assignedMembers.length,
        todayAttendance: todayAttendance.length,
        assignedWorkouts: workoutCount,
        assignedDiets: dietCount
      },
      assignedMembers,
      todayAttendance,
      upcomingExpirations
    });
  } catch (err) {
    console.error("Trainer dashboard error:", err);
    res.status(500).json({ error: "Failed to load trainer dashboard." });
  }
});
app.get("/api/dashboard/member", requireAuth, requireRole("member"), (req, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const memberId = req.user.member_id;
    if (!memberId) {
      res.status(404).json({ error: "Member profile not found." });
      return;
    }
    const member = db.prepare(
      `SELECT m.*, u.full_name, u.email, u.username, u.phone, u.avatar_url,
                p.name as plan_name, p.duration_days as plan_duration, p.price as plan_price, p.benefits as plan_benefits,
                tu.full_name as trainer_name, tu.email as trainer_email, tu.phone as trainer_phone,
                t.specialization as trainer_specialization, t.experience_years as trainer_experience
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         LEFT JOIN trainers t ON t.id = m.trainer_id
         LEFT JOIN users tu ON tu.id = t.user_id
         WHERE m.id = ?`
    ).get(memberId);
    const payments = db.prepare(
      `SELECT py.*, p.name as plan_name
         FROM payments py
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         WHERE py.member_id = ?
         ORDER BY py.payment_date DESC, py.id DESC`
    ).all(memberId);
    const workouts = db.prepare(
      `SELECT w.*, tu.full_name as trainer_name
         FROM workout_plans w
         JOIN trainers t ON t.id = w.trainer_id
         JOIN users tu ON tu.id = t.user_id
         WHERE w.member_id = ?
         ORDER BY w.is_completed ASC, w.id DESC`
    ).all(memberId);
    const diets = db.prepare(
      `SELECT d.*, tu.full_name as trainer_name
         FROM diet_plans d
         JOIN trainers t ON t.id = d.trainer_id
         JOIN users tu ON tu.id = t.user_id
         WHERE d.member_id = ?
         ORDER BY CASE d.meal_category
           WHEN 'Breakfast' THEN 1
           WHEN 'Lunch' THEN 2
           WHEN 'Snacks' THEN 3
           ELSE 4 END, d.id DESC`
    ).all(memberId);
    const attendance = db.prepare(`SELECT * FROM attendance WHERE member_id = ? ORDER BY date DESC LIMIT 30`).all(memberId);
    const progress = db.prepare(`SELECT * FROM fitness_progress WHERE member_id = ? ORDER BY recorded_date ASC, id ASC`).all(memberId);
    const notifications = db.prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30`).all(req.user.id);
    res.json({
      member,
      payments,
      workouts,
      diets,
      attendance,
      progress,
      notifications
    });
  } catch (err) {
    console.error("Member dashboard error:", err);
    res.status(500).json({ error: "Failed to load member dashboard." });
  }
});
app.get("/api/members", requireAuth, requireRole("admin", "trainer"), (req, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const q = String(req.query.q || "").trim().toLowerCase();
    const status = String(req.query.status || "").trim();
    const sortBy = String(req.query.sortBy || "id");
    const sortDir = String(req.query.sortDir || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(50, parsePositiveInt(req.query.pageSize, 10));
    const whereClauses = [];
    const params = [];
    if (req.user.role === "trainer") {
      whereClauses.push("m.trainer_id = ?");
      params.push(req.user.trainer_id ?? -1);
    } else if (req.query.trainerId) {
      whereClauses.push("m.trainer_id = ?");
      params.push(Number(req.query.trainerId));
    }
    if (status && ["Active", "Expired", "Pending"].includes(status)) {
      whereClauses.push("m.membership_status = ?");
      params.push(status);
    }
    if (q) {
      whereClauses.push("(lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR lower(m.member_code) LIKE ? OR lower(u.phone) LIKE ?)");
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const sortColumnMap = {
      name: "u.full_name",
      joining_date: "m.joining_date",
      membership_end_date: "m.membership_end_date",
      status: "m.membership_status",
      id: "m.id"
    };
    const orderCol = sortColumnMap[sortBy] || "m.id";
    const countRow = db.prepare(`SELECT COUNT(*) as total FROM members m JOIN users u ON u.id = m.user_id ${whereSQL}`).get(...params);
    const offset = (page - 1) * pageSize;
    const rows = db.prepare(
      `SELECT m.*, u.full_name, u.email, u.username, u.phone, u.avatar_url,
                p.name as plan_name, p.price as plan_price, p.duration_days as plan_duration,
                tu.full_name as trainer_name
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         LEFT JOIN trainers t ON t.id = m.trainer_id
         LEFT JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY ${orderCol} ${sortDir}
         LIMIT ? OFFSET ?`
    ).all(...params, pageSize, offset);
    res.json({
      items: rows,
      total: countRow.total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(countRow.total / pageSize))
    });
  } catch (err) {
    console.error("List members error:", err);
    res.status(500).json({ error: "Failed to load members." });
  }
});
app.post("/api/members", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const {
      full_name,
      email,
      phone,
      password,
      age,
      gender,
      address,
      joining_date,
      trainer_id,
      plan_id
    } = req.body ?? {};
    if (!full_name || !email) {
      res.status(400).json({ error: "Member name and email are required." });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const existing = db.prepare(`SELECT id FROM users WHERE lower(email) = ?`).get(cleanEmail);
    if (existing) {
      res.status(409).json({ error: "A user with this email already exists." });
      return;
    }
    const usernameBase = cleanEmail.split("@")[0].replace(/[^a-z0-9._-]/g, "");
    const username = `${usernameBase}${crypto3.randomInt(10, 99)}`;
    const rawPass = password && String(password).length >= 6 ? String(password) : "Member@123";
    const joinDate = joining_date || todayISO();
    let startDate = null;
    let endDate = null;
    let status = "Pending";
    if (plan_id) {
      const plan = db.prepare(`SELECT id, duration_days, name FROM membership_plans WHERE id = ?`).get(Number(plan_id));
      if (plan) {
        startDate = joinDate;
        endDate = addDaysISO(joinDate, plan.duration_days);
        status = "Active";
      }
    }
    db.exec("BEGIN");
    try {
      const uRes = db.prepare(
        `INSERT INTO users (email, username, password_hash, role, full_name, phone) VALUES (?, ?, ?, 'member', ?, ?)`
      ).run(cleanEmail, username, hashPassword(rawPass), String(full_name).trim(), String(phone || "").trim());
      const userId = Number(uRes.lastInsertRowid);
      const memberCode = generateMemberCode();
      const mRes = db.prepare(
        `INSERT INTO members (user_id, member_code, age, gender, address, joining_date, trainer_id, plan_id, membership_start_date, membership_end_date, membership_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        userId,
        memberCode,
        Math.max(14, Math.min(100, Number(age) || 25)),
        ["Male", "Female", "Other"].includes(gender) ? gender : "Other",
        String(address || "").trim(),
        joinDate,
        trainer_id ? Number(trainer_id) : null,
        plan_id ? Number(plan_id) : null,
        startDate,
        endDate,
        status
      );
      createNotification(
        userId,
        "Membership Profile Created",
        `Welcome ${String(full_name).trim()}! Your member ID is ${memberCode}.`,
        "membership"
      );
      db.exec("COMMIT");
      res.status(201).json({ id: Number(mRes.lastInsertRowid), member_code: memberCode });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Create member error:", err);
    res.status(500).json({ error: "Failed to create member." });
  }
});
app.patch("/api/members/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const existing = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId);
    if (!existing) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    const { full_name, email, phone, age, gender, address, joining_date, trainer_id, membership_status } = req.body ?? {};
    db.exec("BEGIN");
    try {
      if (full_name || email || phone !== void 0) {
        const userCur = db.prepare(`SELECT full_name, email, phone FROM users WHERE id = ?`).get(existing.user_id);
        db.prepare(`UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ?`).run(
          full_name ? String(full_name).trim() : userCur.full_name,
          email ? String(email).trim().toLowerCase() : userCur.email,
          phone !== void 0 ? String(phone).trim() : userCur.phone,
          existing.user_id
        );
      }
      const memCur = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId);
      const validStatus = ["Active", "Expired", "Pending"].includes(membership_status) ? membership_status : memCur.membership_status;
      db.prepare(
        `UPDATE members SET age = ?, gender = ?, address = ?, joining_date = ?, trainer_id = ?, membership_status = ? WHERE id = ?`
      ).run(
        age ? Math.max(14, Math.min(100, Number(age))) : memCur.age,
        ["Male", "Female", "Other"].includes(gender) ? gender : memCur.gender,
        address !== void 0 ? String(address).trim() : memCur.address,
        joining_date || memCur.joining_date,
        trainer_id === "" || trainer_id === null ? null : trainer_id ? Number(trainer_id) : memCur.trainer_id,
        validStatus,
        memberId
      );
      db.exec("COMMIT");
      res.json({ ok: true });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Update member error:", err);
    res.status(500).json({ error: "Failed to update member." });
  }
});
app.delete("/api/members/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const existing = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId);
    if (!existing) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(existing.user_id);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete member error:", err);
    res.status(500).json({ error: "Failed to delete member." });
  }
});
app.post("/api/members/:id/assign-trainer", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { trainer_id } = req.body ?? {};
    const member = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId);
    if (!member) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    if (!trainer_id) {
      db.prepare(`UPDATE members SET trainer_id = NULL WHERE id = ?`).run(memberId);
      res.json({ ok: true });
      return;
    }
    const trainer = db.prepare(`SELECT t.id, u.full_name FROM trainers t JOIN users u ON u.id = t.user_id WHERE t.id = ?`).get(Number(trainer_id));
    if (!trainer) {
      res.status(404).json({ error: "Trainer not found." });
      return;
    }
    db.prepare(`UPDATE members SET trainer_id = ? WHERE id = ?`).run(trainer.id, memberId);
    createNotification(
      member.user_id,
      "Trainer Assigned",
      `${trainer.full_name} has been assigned as your personal trainer.`,
      "general"
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("Assign trainer error:", err);
    res.status(500).json({ error: "Failed to assign trainer." });
  }
});
app.post("/api/members/:id/assign-plan", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { plan_id, start_date } = req.body ?? {};
    const member = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId);
    const plan = db.prepare(`SELECT id, name, duration_days, price FROM membership_plans WHERE id = ?`).get(Number(plan_id));
    if (!member || !plan) {
      res.status(404).json({ error: "Member or membership plan not found." });
      return;
    }
    const start = start_date || todayISO();
    const end = addDaysISO(start, plan.duration_days);
    db.prepare(
      `UPDATE members
       SET plan_id = ?, membership_start_date = ?, membership_end_date = ?, membership_status = 'Active'
       WHERE id = ?`
    ).run(plan.id, start, end, memberId);
    createNotification(
      member.user_id,
      "Membership Plan Assigned",
      `Your ${plan.name} plan is active from ${start} to ${end}.`,
      "membership"
    );
    res.json({ start_date: start, end_date: end, status: "Active" });
  } catch (err) {
    console.error("Assign plan error:", err);
    res.status(500).json({ error: "Failed to assign membership plan." });
  }
});
app.post("/api/members/:id/renew", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { plan_id } = req.body ?? {};
    const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId);
    if (!member) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    const chosenPlanId = plan_id ? Number(plan_id) : member.plan_id;
    const plan = db.prepare(`SELECT id, name, duration_days FROM membership_plans WHERE id = ?`).get(chosenPlanId);
    if (!plan) {
      res.status(400).json({ error: "Please select a valid membership plan to renew." });
      return;
    }
    const today = todayISO();
    const baseStart = member.membership_status === "Active" && member.membership_end_date && member.membership_end_date >= today ? member.membership_end_date : today;
    const newStart = member.membership_status === "Active" && member.membership_start_date ? member.membership_start_date : today;
    const newEnd = addDaysISO(baseStart, plan.duration_days);
    db.prepare(
      `UPDATE members
       SET plan_id = ?, membership_start_date = ?, membership_end_date = ?, membership_status = 'Active'
       WHERE id = ?`
    ).run(plan.id, newStart, newEnd, memberId);
    createNotification(
      member.user_id,
      "Membership Renewed",
      `Your ${plan.name} membership has been renewed and is valid through ${newEnd}.`,
      "membership"
    );
    res.json({ start_date: newStart, end_date: newEnd, status: "Active" });
  } catch (err) {
    console.error("Renew error:", err);
    res.status(500).json({ error: "Failed to renew membership." });
  }
});
app.get("/api/trainers", requireAuth, (_req, res) => {
  try {
    const rows = db.prepare(
      `SELECT t.*, u.full_name, u.email, u.username, u.phone, u.avatar_url,
                (SELECT COUNT(*) FROM members m WHERE m.trainer_id = t.id) as assigned_count
         FROM trainers t
         JOIN users u ON u.id = t.user_id
         ORDER BY t.id DESC`
    ).all();
    res.json({ items: rows });
  } catch (err) {
    console.error("List trainers error:", err);
    res.status(500).json({ error: "Failed to load trainers." });
  }
});
app.post("/api/trainers", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { full_name, email, phone, password, specialization, experience_years, salary, bio } = req.body ?? {};
    if (!full_name || !email || !specialization) {
      res.status(400).json({ error: "Trainer name, email, and specialization are required." });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    if (db.prepare(`SELECT id FROM users WHERE lower(email) = ?`).get(cleanEmail)) {
      res.status(409).json({ error: "Email is already registered." });
      return;
    }
    const username = `${cleanEmail.split("@")[0].replace(/[^a-z0-9._-]/g, "")}${crypto3.randomInt(10, 99)}`;
    const rawPass = password && String(password).length >= 6 ? String(password) : "Trainer@123";
    db.exec("BEGIN");
    try {
      const uRes = db.prepare(
        `INSERT INTO users (email, username, password_hash, role, full_name, phone) VALUES (?, ?, ?, 'trainer', ?, ?)`
      ).run(cleanEmail, username, hashPassword(rawPass), String(full_name).trim(), String(phone || "").trim());
      const tRes = db.prepare(
        `INSERT INTO trainers (user_id, specialization, experience_years, salary, bio) VALUES (?, ?, ?, ?, ?)`
      ).run(
        Number(uRes.lastInsertRowid),
        String(specialization).trim(),
        Math.max(0, Number(experience_years) || 1),
        Math.max(0, Number(salary) || 0),
        String(bio || "").trim()
      );
      db.exec("COMMIT");
      res.status(201).json({ id: Number(tRes.lastInsertRowid) });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Create trainer error:", err);
    res.status(500).json({ error: "Failed to add trainer." });
  }
});
app.patch("/api/trainers/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const trainerId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM trainers WHERE id = ?`).get(trainerId);
    if (!existing) {
      res.status(404).json({ error: "Trainer not found." });
      return;
    }
    const { full_name, email, phone, specialization, experience_years, salary, bio } = req.body ?? {};
    const uCur = db.prepare(`SELECT full_name, email, phone FROM users WHERE id = ?`).get(existing.user_id);
    db.exec("BEGIN");
    try {
      db.prepare(`UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ?`).run(
        full_name ? String(full_name).trim() : uCur.full_name,
        email ? String(email).trim().toLowerCase() : uCur.email,
        phone !== void 0 ? String(phone).trim() : uCur.phone,
        existing.user_id
      );
      db.prepare(`UPDATE trainers SET specialization = ?, experience_years = ?, salary = ?, bio = ? WHERE id = ?`).run(
        specialization ? String(specialization).trim() : existing.specialization,
        experience_years !== void 0 ? Math.max(0, Number(experience_years)) : existing.experience_years,
        salary !== void 0 ? Math.max(0, Number(salary)) : existing.salary,
        bio !== void 0 ? String(bio).trim() : existing.bio,
        trainerId
      );
      db.exec("COMMIT");
      res.json({ ok: true });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Update trainer error:", err);
    res.status(500).json({ error: "Failed to update trainer." });
  }
});
app.delete("/api/trainers/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const trainerId = Number(req.params.id);
    const existing = db.prepare(`SELECT user_id FROM trainers WHERE id = ?`).get(trainerId);
    if (!existing) {
      res.status(404).json({ error: "Trainer not found." });
      return;
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(existing.user_id);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete trainer error:", err);
    res.status(500).json({ error: "Failed to delete trainer." });
  }
});
app.get("/api/plans", requireAuth, (_req, res) => {
  try {
    const rows = db.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM members m WHERE m.plan_id = p.id AND m.membership_status = 'Active') as active_subscribers
         FROM membership_plans p
         ORDER BY p.duration_days ASC`
    ).all();
    res.json({ items: rows });
  } catch (err) {
    console.error("List plans error:", err);
    res.status(500).json({ error: "Failed to load membership plans." });
  }
});
app.post("/api/plans", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { name, duration_days, price, benefits } = req.body ?? {};
    if (!name || !duration_days || price === void 0) {
      res.status(400).json({ error: "Plan name, duration days, and price are required." });
      return;
    }
    const r = db.prepare(`INSERT INTO membership_plans (name, duration_days, price, benefits) VALUES (?, ?, ?, ?)`).run(
      String(name).trim(),
      Math.max(1, Number(duration_days)),
      Math.max(0, Number(price)),
      String(benefits || "").trim()
    );
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    console.error("Create plan error:", err);
    res.status(500).json({ error: "Failed to create membership plan (name must be unique)." });
  }
});
app.patch("/api/plans/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const planId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM membership_plans WHERE id = ?`).get(planId);
    if (!existing) {
      res.status(404).json({ error: "Membership plan not found." });
      return;
    }
    const { name, duration_days, price, benefits } = req.body ?? {};
    db.prepare(`UPDATE membership_plans SET name = ?, duration_days = ?, price = ?, benefits = ? WHERE id = ?`).run(
      name ? String(name).trim() : existing.name,
      duration_days ? Math.max(1, Number(duration_days)) : existing.duration_days,
      price !== void 0 ? Math.max(0, Number(price)) : existing.price,
      benefits !== void 0 ? String(benefits).trim() : existing.benefits,
      planId
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("Update plan error:", err);
    res.status(500).json({ error: "Failed to update membership plan." });
  }
});
app.delete("/api/plans/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const planId = Number(req.params.id);
    db.prepare(`DELETE FROM membership_plans WHERE id = ?`).run(planId);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete plan error:", err);
    res.status(500).json({ error: "Failed to delete plan." });
  }
});
app.get("/api/payments", requireAuth, requireRole("admin", "member"), (req, res) => {
  try {
    const q = String(req.query.q || "").trim().toLowerCase();
    const status = String(req.query.status || "").trim();
    const method = String(req.query.method || "").trim();
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(50, parsePositiveInt(req.query.pageSize, 12));
    const whereClauses = [];
    const params = [];
    if (req.user.role === "member") {
      whereClauses.push("py.member_id = ?");
      params.push(req.user.member_id ?? -1);
    }
    if (status && ["Pending", "Completed"].includes(status)) {
      whereClauses.push("py.status = ?");
      params.push(status);
    }
    if (method && ["Cash", "UPI", "Card"].includes(method)) {
      whereClauses.push("py.payment_method = ?");
      params.push(method);
    }
    if (q) {
      whereClauses.push("(lower(u.full_name) LIKE ? OR lower(py.transaction_id) LIKE ? OR lower(py.receipt_number) LIKE ?)");
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const totalRow = db.prepare(
      `SELECT COUNT(*) as total
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         ${whereSQL}`
    ).get(...params);
    const items = db.prepare(
      `SELECT py.*, u.full_name as member_name, u.email as member_email, m.member_code,
                p.name as plan_name, cu.full_name as confirmed_by_name
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         LEFT JOIN users cu ON cu.id = py.confirmed_by
         ${whereSQL}
         ORDER BY py.payment_date DESC, py.id DESC
         LIMIT ? OFFSET ?`
    ).all(...params, pageSize, (page - 1) * pageSize);
    const summary = db.prepare(
      `SELECT
           COALESCE(SUM(CASE WHEN status = 'Completed' THEN amount ELSE 0 END), 0) as total_completed,
           COALESCE(SUM(CASE WHEN status = 'Pending' THEN amount ELSE 0 END), 0) as total_pending
         FROM payments`
    ).get();
    res.json({
      items,
      total: totalRow.total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(totalRow.total / pageSize)),
      summary
    });
  } catch (err) {
    console.error("List payments error:", err);
    res.status(500).json({ error: "Failed to load payments." });
  }
});
app.post("/api/payments", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { member_id, plan_id, amount, payment_date, payment_method, transaction_id, notes } = req.body ?? {};
    if (!member_id || amount === void 0 || !payment_method || !transaction_id) {
      res.status(400).json({ error: "Member, amount, payment method, and transaction ID are required." });
      return;
    }
    if (!["Cash", "UPI", "Card"].includes(payment_method)) {
      res.status(400).json({ error: "Payment method must be Cash, UPI, or Card." });
      return;
    }
    const member = db.prepare(`SELECT id, user_id FROM members WHERE id = ?`).get(Number(member_id));
    if (!member) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    const receiptNumber = generateReceiptNumber();
    const cleanAmount = Math.max(0.01, Number(amount));
    const payDate = payment_date || todayISO();
    const r = db.prepare(
      `INSERT INTO payments (member_id, plan_id, amount, payment_date, payment_method, transaction_id, status, receipt_number, notes)
         VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`
    ).run(
      member.id,
      plan_id ? Number(plan_id) : null,
      cleanAmount,
      payDate,
      payment_method,
      String(transaction_id).trim(),
      receiptNumber,
      String(notes || "").trim()
    );
    createNotification(
      member.user_id,
      "Payment Recorded (Pending Confirmation)",
      `Payment of $${cleanAmount.toFixed(2)} via ${payment_method} (${String(transaction_id).trim()}) is recorded and awaiting confirmation.`,
      "payment"
    );
    res.status(201).json({ id: Number(r.lastInsertRowid), receipt_number: receiptNumber, status: "Pending" });
  } catch (err) {
    console.error("Record payment error:", err);
    res.status(500).json({ error: "Failed to record payment." });
  }
});
app.patch("/api/payments/:id/confirm", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const paymentId = Number(req.params.id);
    const payment = db.prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId);
    if (!payment) {
      res.status(404).json({ error: "Payment record not found." });
      return;
    }
    if (payment.status === "Completed") {
      res.status(400).json({ error: "Payment is already confirmed." });
      return;
    }
    const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(payment.member_id);
    db.exec("BEGIN");
    try {
      db.prepare(
        `UPDATE payments SET status = 'Completed', confirmed_by = ?, confirmed_at = ? WHERE id = ?`
      ).run(req.user.id, (/* @__PURE__ */ new Date()).toISOString(), paymentId);
      if (payment.plan_id) {
        const plan = db.prepare(`SELECT id, name, duration_days FROM membership_plans WHERE id = ?`).get(payment.plan_id);
        if (plan) {
          const today = todayISO();
          const baseDate = member.membership_status === "Active" && member.membership_end_date && member.membership_end_date >= today ? member.membership_end_date : today;
          const startDate = member.membership_status === "Active" && member.membership_start_date ? member.membership_start_date : today;
          const endDate = addDaysISO(baseDate, plan.duration_days);
          db.prepare(
            `UPDATE members
             SET plan_id = ?, membership_start_date = ?, membership_end_date = ?, membership_status = 'Active'
             WHERE id = ?`
          ).run(plan.id, startDate, endDate, member.id);
        }
      }
      createNotification(
        member.user_id,
        "Payment Confirmed",
        `Your payment of $${Number(payment.amount).toFixed(2)} (Receipt ${payment.receipt_number}) has been confirmed.`,
        "payment"
      );
      db.exec("COMMIT");
      res.json({ ok: true, status: "Completed" });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Confirm payment error:", err);
    res.status(500).json({ error: "Failed to confirm payment." });
  }
});
app.get("/api/payments/:id/receipt", requireAuth, requireRole("admin", "member"), (req, res) => {
  try {
    const paymentId = Number(req.params.id);
    const receipt = db.prepare(
      `SELECT py.*, u.full_name as member_name, u.email as member_email, u.phone as member_phone,
                m.member_code, m.address as member_address,
                p.name as plan_name, p.duration_days as plan_duration,
                cu.full_name as confirmed_by_name
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         LEFT JOIN users cu ON cu.id = py.confirmed_by
         WHERE py.id = ?`
    ).get(paymentId);
    if (!receipt) {
      res.status(404).json({ error: "Receipt not found." });
      return;
    }
    if (req.user.role === "member" && receipt.member_id !== req.user.member_id) {
      res.status(403).json({ error: "Access denied to this receipt." });
      return;
    }
    res.json({ receipt });
  } catch (err) {
    console.error("Receipt error:", err);
    res.status(500).json({ error: "Failed to load receipt." });
  }
});
app.get("/api/workouts", requireAuth, (req, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const whereClauses = [];
    const params = [];
    if (req.user.role === "member") {
      whereClauses.push("w.member_id = ?");
      params.push(req.user.member_id ?? -1);
    } else if (req.user.role === "trainer") {
      whereClauses.push("m.trainer_id = ?");
      params.push(req.user.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push("w.member_id = ?");
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push("w.member_id = ?");
      params.push(memberFilter);
    }
    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT w.*, mu.full_name as member_name, m.member_code, tu.full_name as trainer_name
         FROM workout_plans w
         JOIN members m ON m.id = w.member_id
         JOIN users mu ON mu.id = m.user_id
         JOIN trainers t ON t.id = w.trainer_id
         JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY w.is_completed ASC, w.id DESC`
    ).all(...params);
    res.json({ items: rows });
  } catch (err) {
    console.error("List workouts error:", err);
    res.status(500).json({ error: "Failed to load workout plans." });
  }
});
app.post("/api/workouts", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    const { member_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day } = req.body ?? {};
    if (!member_id || !title || !exercise_name) {
      res.status(400).json({ error: "Member, plan title, and exercise name are required." });
      return;
    }
    const member = db.prepare(`SELECT id, user_id, trainer_id FROM members WHERE id = ?`).get(Number(member_id));
    if (!member) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    if (req.user.role === "trainer" && member.trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "You can only create workout plans for your assigned members." });
      return;
    }
    const trainerId = req.user.trainer_id || member.trainer_id;
    if (!trainerId) {
      res.status(400).json({ error: "Member must have an assigned trainer before assigning a workout plan." });
      return;
    }
    const r = db.prepare(
      `INSERT INTO workout_plans (member_id, trainer_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      member.id,
      trainerId,
      String(title).trim(),
      String(goal || "").trim(),
      String(exercise_name).trim(),
      Math.max(1, Number(sets) || 3),
      String(repetitions || "10-12").trim(),
      Math.max(1, Number(duration_minutes) || 30),
      Math.max(10, Number(rest_seconds) || 60),
      String(schedule_day || "Monday").trim()
    );
    createNotification(
      member.user_id,
      "Workout Plan Assigned",
      `New exercise "${String(exercise_name).trim()}" added under "${String(title).trim()}".`,
      "workout"
    );
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    console.error("Create workout error:", err);
    res.status(500).json({ error: "Failed to create workout plan." });
  }
});
app.patch("/api/workouts/:id", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = db.prepare(
      `SELECT w.*, m.user_id as member_user_id, m.trainer_id as member_trainer_id
         FROM workout_plans w JOIN members m ON m.id = w.member_id WHERE w.id = ?`
    ).get(workoutId);
    if (!existing) {
      res.status(404).json({ error: "Workout plan not found." });
      return;
    }
    if (req.user.role === "trainer" && existing.member_trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "Not authorized to modify this workout plan." });
      return;
    }
    const { title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day } = req.body ?? {};
    db.prepare(
      `UPDATE workout_plans
       SET title = ?, goal = ?, exercise_name = ?, sets = ?, repetitions = ?, duration_minutes = ?, rest_seconds = ?, schedule_day = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      title ? String(title).trim() : existing.title,
      goal !== void 0 ? String(goal).trim() : existing.goal,
      exercise_name ? String(exercise_name).trim() : existing.exercise_name,
      sets ? Math.max(1, Number(sets)) : existing.sets,
      repetitions ? String(repetitions).trim() : existing.repetitions,
      duration_minutes ? Math.max(1, Number(duration_minutes)) : existing.duration_minutes,
      rest_seconds ? Math.max(10, Number(rest_seconds)) : existing.rest_seconds,
      schedule_day ? String(schedule_day).trim() : existing.schedule_day,
      workoutId
    );
    createNotification(
      existing.member_user_id,
      "Workout Plan Updated",
      `Your workout plan "${title ? String(title).trim() : existing.title}" has been updated.`,
      "workout"
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("Update workout error:", err);
    res.status(500).json({ error: "Failed to update workout plan." });
  }
});
app.patch("/api/workouts/:id/toggle-complete", requireAuth, (req, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = db.prepare(
      `SELECT w.*, m.trainer_id as member_trainer_id FROM workout_plans w JOIN members m ON m.id = w.member_id WHERE w.id = ?`
    ).get(workoutId);
    if (!existing) {
      res.status(404).json({ error: "Workout plan not found." });
      return;
    }
    if (req.user.role === "member" && existing.member_id !== req.user.member_id) {
      res.status(403).json({ error: "Access denied." });
      return;
    }
    if (req.user.role === "trainer" && existing.member_trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "Access denied." });
      return;
    }
    const nextCompleted = existing.is_completed ? 0 : 1;
    const completedAt = nextCompleted ? (/* @__PURE__ */ new Date()).toISOString() : null;
    db.prepare(`UPDATE workout_plans SET is_completed = ?, completed_at = ? WHERE id = ?`).run(
      nextCompleted,
      completedAt,
      workoutId
    );
    res.json({ is_completed: nextCompleted, completed_at: completedAt });
  } catch (err) {
    console.error("Toggle workout error:", err);
    res.status(500).json({ error: "Failed to update workout status." });
  }
});
app.delete("/api/workouts/:id", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = db.prepare(
      `SELECT w.id, m.trainer_id as member_trainer_id FROM workout_plans w JOIN members m ON m.id = w.member_id WHERE w.id = ?`
    ).get(workoutId);
    if (!existing) {
      res.status(404).json({ error: "Workout plan not found." });
      return;
    }
    if (req.user.role === "trainer" && existing.member_trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "Not authorized to remove this workout plan." });
      return;
    }
    db.prepare(`DELETE FROM workout_plans WHERE id = ?`).run(workoutId);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete workout error:", err);
    res.status(500).json({ error: "Failed to delete workout plan." });
  }
});
app.get("/api/diets", requireAuth, (req, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const category = String(req.query.category || "").trim();
    const whereClauses = [];
    const params = [];
    if (req.user.role === "member") {
      whereClauses.push("d.member_id = ?");
      params.push(req.user.member_id ?? -1);
    } else if (req.user.role === "trainer") {
      whereClauses.push("m.trainer_id = ?");
      params.push(req.user.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push("d.member_id = ?");
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push("d.member_id = ?");
      params.push(memberFilter);
    }
    if (category && ["Breakfast", "Lunch", "Dinner", "Snacks"].includes(category)) {
      whereClauses.push("d.meal_category = ?");
      params.push(category);
    }
    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT d.*, mu.full_name as member_name, m.member_code, tu.full_name as trainer_name
         FROM diet_plans d
         JOIN members m ON m.id = d.member_id
         JOIN users mu ON mu.id = m.user_id
         JOIN trainers t ON t.id = d.trainer_id
         JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY CASE d.meal_category
           WHEN 'Breakfast' THEN 1
           WHEN 'Lunch' THEN 2
           WHEN 'Snacks' THEN 3
           ELSE 4 END, d.id DESC`
    ).all(...params);
    res.json({ items: rows });
  } catch (err) {
    console.error("List diets error:", err);
    res.status(500).json({ error: "Failed to load diet plans." });
  }
});
app.post("/api/diets", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    const { member_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes } = req.body ?? {};
    if (!member_id || !meal_category || !meal_name || !food_items || !quantity) {
      res.status(400).json({ error: "Member, meal category, meal name, food items, and quantity are required." });
      return;
    }
    if (!["Breakfast", "Lunch", "Dinner", "Snacks"].includes(meal_category)) {
      res.status(400).json({ error: "Meal category must be Breakfast, Lunch, Dinner, or Snacks." });
      return;
    }
    const member = db.prepare(`SELECT id, user_id, trainer_id FROM members WHERE id = ?`).get(Number(member_id));
    if (!member) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    if (req.user.role === "trainer" && member.trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "You can only assign diet plans to your assigned members." });
      return;
    }
    const trainerId = req.user.trainer_id || member.trainer_id;
    if (!trainerId) {
      res.status(400).json({ error: "Member must have an assigned trainer first." });
      return;
    }
    const r = db.prepare(
      `INSERT INTO diet_plans (member_id, trainer_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      member.id,
      trainerId,
      meal_category,
      String(meal_name).trim(),
      String(food_items).trim(),
      String(quantity).trim(),
      Math.max(0, Number(calories) || 0),
      Math.max(0, Number(protein_grams) || 0),
      String(notes || "").trim()
    );
    createNotification(
      member.user_id,
      "Diet Plan Assigned",
      `New ${meal_category} meal "${String(meal_name).trim()}" (${Math.max(0, Number(calories) || 0)} kcal) has been added to your diet plan.`,
      "diet"
    );
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    console.error("Create diet error:", err);
    res.status(500).json({ error: "Failed to create diet plan." });
  }
});
app.patch("/api/diets/:id", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    const dietId = Number(req.params.id);
    const existing = db.prepare(
      `SELECT d.*, m.user_id as member_user_id, m.trainer_id as member_trainer_id
         FROM diet_plans d JOIN members m ON m.id = d.member_id WHERE d.id = ?`
    ).get(dietId);
    if (!existing) {
      res.status(404).json({ error: "Diet plan not found." });
      return;
    }
    if (req.user.role === "trainer" && existing.member_trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "Not authorized to update this diet plan." });
      return;
    }
    const { meal_category, meal_name, food_items, quantity, calories, protein_grams, notes } = req.body ?? {};
    const validCat = ["Breakfast", "Lunch", "Dinner", "Snacks"].includes(meal_category) ? meal_category : existing.meal_category;
    db.prepare(
      `UPDATE diet_plans
       SET meal_category = ?, meal_name = ?, food_items = ?, quantity = ?, calories = ?, protein_grams = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      validCat,
      meal_name ? String(meal_name).trim() : existing.meal_name,
      food_items ? String(food_items).trim() : existing.food_items,
      quantity ? String(quantity).trim() : existing.quantity,
      calories !== void 0 ? Math.max(0, Number(calories)) : existing.calories,
      protein_grams !== void 0 ? Math.max(0, Number(protein_grams)) : existing.protein_grams,
      notes !== void 0 ? String(notes).trim() : existing.notes,
      dietId
    );
    createNotification(
      existing.member_user_id,
      "Diet Plan Updated",
      `Your ${validCat} meal "${meal_name ? String(meal_name).trim() : existing.meal_name}" has been updated.`,
      "diet"
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("Update diet error:", err);
    res.status(500).json({ error: "Failed to update diet plan." });
  }
});
app.delete("/api/diets/:id", requireAuth, requireRole("trainer", "admin"), (req, res) => {
  try {
    const dietId = Number(req.params.id);
    const existing = db.prepare(
      `SELECT d.id, m.trainer_id as member_trainer_id FROM diet_plans d JOIN members m ON m.id = d.member_id WHERE d.id = ?`
    ).get(dietId);
    if (!existing) {
      res.status(404).json({ error: "Diet plan not found." });
      return;
    }
    if (req.user.role === "trainer" && existing.member_trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "Not authorized to delete this diet plan." });
      return;
    }
    db.prepare(`DELETE FROM diet_plans WHERE id = ?`).run(dietId);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete diet error:", err);
    res.status(500).json({ error: "Failed to delete diet plan." });
  }
});
app.get("/api/attendance", requireAuth, (req, res) => {
  try {
    const dateFilter = String(req.query.date || "").trim();
    const monthFilter = String(req.query.month || todayISO().slice(0, 7)).trim();
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const whereClauses = [];
    const params = [];
    if (req.user.role === "member") {
      whereClauses.push("a.member_id = ?");
      params.push(req.user.member_id ?? -1);
    } else if (req.user.role === "trainer") {
      whereClauses.push("m.trainer_id = ?");
      params.push(req.user.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push("a.member_id = ?");
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push("a.member_id = ?");
      params.push(memberFilter);
    }
    if (dateFilter) {
      whereClauses.push("a.date = ?");
      params.push(dateFilter);
    } else if (monthFilter) {
      whereClauses.push("substr(a.date, 1, 7) = ?");
      params.push(monthFilter);
    }
    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const items = db.prepare(
      `SELECT a.*, u.full_name as member_name, m.member_code, tu.full_name as trainer_name
         FROM attendance a
         JOIN members m ON m.id = a.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN trainers t ON t.id = m.trainer_id
         LEFT JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY a.date DESC, a.check_in_time DESC`
    ).all(...params);
    const today = todayISO();
    const monthlySummary = db.prepare(
      `SELECT a.date, COUNT(*) as check_ins
         FROM attendance a
         JOIN members m ON m.id = a.member_id
         ${whereSQL}
         GROUP BY a.date
         ORDER BY a.date ASC`
    ).all(...params);
    const todayRow = db.prepare(
      `SELECT COUNT(*) as cnt FROM attendance a JOIN members m ON m.id = a.member_id
         WHERE a.date = ? ${req.user.role === "trainer" ? "AND m.trainer_id = ?" : req.user.role === "member" ? "AND a.member_id = ?" : ""}`
    ).get(
      ...req.user.role === "trainer" ? [today, req.user.trainer_id ?? -1] : req.user.role === "member" ? [today, req.user.member_id ?? -1] : [today]
    );
    res.json({
      items,
      monthlySummary,
      todayCount: todayRow.cnt,
      month: monthFilter
    });
  } catch (err) {
    console.error("List attendance error:", err);
    res.status(500).json({ error: "Failed to load attendance records." });
  }
});
app.post("/api/attendance/check-in", requireAuth, (req, res) => {
  try {
    let targetMemberId = req.user.member_id;
    if (req.user.role === "admin" && req.body?.member_id) {
      targetMemberId = Number(req.body.member_id);
    }
    if (!targetMemberId) {
      res.status(400).json({ error: "Member profile required to check in." });
      return;
    }
    const today = todayISO();
    const existing = db.prepare(`SELECT id, check_in_time FROM attendance WHERE member_id = ? AND date = ?`).get(targetMemberId, today);
    if (existing) {
      res.status(409).json({
        error: `Attendance already marked for today (${today}) at ${existing.check_in_time}. Duplicate entries on the same day are not allowed.`
      });
      return;
    }
    const checkInTime = nowTimeHHMM();
    const notes = String(req.body?.notes || "").trim();
    const r = db.prepare(`INSERT INTO attendance (member_id, date, check_in_time, notes) VALUES (?, ?, ?, ?)`).run(targetMemberId, today, checkInTime, notes);
    res.status(201).json({ id: Number(r.lastInsertRowid), date: today, check_in_time: checkInTime });
  } catch (err) {
    if (String(err?.message || "").includes("UNIQUE")) {
      res.status(409).json({ error: "Duplicate attendance entry for today is not permitted." });
      return;
    }
    console.error("Check-in error:", err);
    res.status(500).json({ error: "Failed to mark attendance check-in." });
  }
});
app.post("/api/attendance/check-out", requireAuth, (req, res) => {
  try {
    let targetMemberId = req.user.member_id;
    if (req.user.role === "admin" && req.body?.member_id) {
      targetMemberId = Number(req.body.member_id);
    }
    if (!targetMemberId) {
      res.status(400).json({ error: "Member profile required to check out." });
      return;
    }
    const today = todayISO();
    const existing = db.prepare(`SELECT id, check_out_time FROM attendance WHERE member_id = ? AND date = ?`).get(targetMemberId, today);
    if (!existing) {
      res.status(404).json({ error: "No active check-in found for today. Please check in first." });
      return;
    }
    if (existing.check_out_time) {
      res.status(400).json({ error: `Already checked out today at ${existing.check_out_time}.` });
      return;
    }
    const checkOutTime = nowTimeHHMM();
    db.prepare(`UPDATE attendance SET check_out_time = ? WHERE id = ?`).run(checkOutTime, existing.id);
    res.json({ date: today, check_out_time: checkOutTime });
  } catch (err) {
    console.error("Check-out error:", err);
    res.status(500).json({ error: "Failed to record check-out." });
  }
});
app.get("/api/progress", requireAuth, (req, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const whereClauses = [];
    const params = [];
    if (req.user.role === "member") {
      whereClauses.push("fp.member_id = ?");
      params.push(req.user.member_id ?? -1);
    } else if (req.user.role === "trainer") {
      whereClauses.push("m.trainer_id = ?");
      params.push(req.user.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push("fp.member_id = ?");
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push("fp.member_id = ?");
      params.push(memberFilter);
    }
    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const items = db.prepare(
      `SELECT fp.*, u.full_name as member_name, m.member_code
         FROM fitness_progress fp
         JOIN members m ON m.id = fp.member_id
         JOIN users u ON u.id = m.user_id
         ${whereSQL}
         ORDER BY fp.recorded_date ASC, fp.id ASC`
    ).all(...params);
    res.json({ items });
  } catch (err) {
    console.error("List progress error:", err);
    res.status(500).json({ error: "Failed to load fitness progress records." });
  }
});
app.post("/api/progress", requireAuth, (req, res) => {
  try {
    const {
      member_id,
      recorded_date,
      weight_kg,
      height_cm,
      body_fat_pct,
      chest_cm,
      waist_cm,
      arm_cm,
      notes
    } = req.body ?? {};
    let targetMemberId = req.user.role === "member" ? req.user.member_id : Number(member_id);
    if (!targetMemberId) {
      res.status(400).json({ error: "Target member is required." });
      return;
    }
    const member = db.prepare(`SELECT id, trainer_id FROM members WHERE id = ?`).get(targetMemberId);
    if (!member) {
      res.status(404).json({ error: "Member not found." });
      return;
    }
    if (req.user.role === "trainer" && member.trainer_id !== req.user.trainer_id) {
      res.status(403).json({ error: "You can only record progress for your assigned members." });
      return;
    }
    const w = Number(weight_kg);
    const h = Number(height_cm);
    if (!Number.isFinite(w) || w <= 20 || w > 350 || !Number.isFinite(h) || h <= 80 || h > 260) {
      res.status(400).json({ error: "Please provide valid weight (kg) and height (cm)." });
      return;
    }
    const bmi = Number((w / Math.pow(h / 100, 2)).toFixed(1));
    const dateVal = recorded_date || todayISO();
    const r = db.prepare(
      `INSERT INTO fitness_progress (member_id, recorded_date, weight_kg, height_cm, bmi, body_fat_pct, chest_cm, waist_cm, arm_cm, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      member.id,
      dateVal,
      w,
      h,
      bmi,
      body_fat_pct !== void 0 && body_fat_pct !== "" ? Number(body_fat_pct) : null,
      chest_cm !== void 0 && chest_cm !== "" ? Number(chest_cm) : null,
      waist_cm !== void 0 && waist_cm !== "" ? Number(waist_cm) : null,
      arm_cm !== void 0 && arm_cm !== "" ? Number(arm_cm) : null,
      String(notes || "").trim()
    );
    res.status(201).json({ id: Number(r.lastInsertRowid), bmi });
  } catch (err) {
    console.error("Create progress error:", err);
    res.status(500).json({ error: "Failed to save fitness progress." });
  }
});
app.get("/api/notifications", requireAuth, (req, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const items = db.prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50`).all(req.user.id);
    const unreadRow = db.prepare(`SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND is_read = 0`).get(req.user.id);
    res.json({ items, unreadCount: unreadRow.cnt });
  } catch (err) {
    console.error("Notifications error:", err);
    res.status(500).json({ error: "Failed to load notifications." });
  }
});
app.patch("/api/notifications/read-all", requireAuth, (req, res) => {
  try {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(req.user.id);
    res.json({ ok: true });
  } catch (err) {
    console.error("Read all notifications error:", err);
    res.status(500).json({ error: "Failed to update notifications." });
  }
});
app.patch("/api/notifications/:id/read", requireAuth, (req, res) => {
  try {
    const id = Number(req.params.id);
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`).run(id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    console.error("Read notification error:", err);
    res.status(500).json({ error: "Failed to mark notification as read." });
  }
});
async function startServer() {
  const PORT = 3e3;
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path2.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexFile = path2.join(distDir, "index.html");
      if (fs2.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build output not found.");
      }
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`IronPeak Gym Management System listening on http://0.0.0.0:${PORT}`);
  });
}
startServer();
