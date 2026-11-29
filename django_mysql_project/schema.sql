-- MySQL 8.0+ Relational Database Schema for IronPeak Gym Management System
CREATE DATABASE IF NOT EXISTS ironpeak_gym CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE ironpeak_gym;

CREATE TABLE auth_user (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(150) NOT NULL UNIQUE,
    email VARCHAR(254) NOT NULL UNIQUE,
    password VARCHAR(128) NOT NULL,
    first_name VARCHAR(150) NOT NULL DEFAULT '',
    last_name VARCHAR(150) NOT NULL DEFAULT '',
    role ENUM('admin', 'trainer', 'member') NOT NULL DEFAULT 'member',
    phone VARCHAR(20) NOT NULL DEFAULT '',
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    date_joined DATETIME(6) NOT NULL
);

CREATE TABLE membership_plans (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(80) NOT NULL UNIQUE,
    duration_days INT NOT NULL,
    price DECIMAL(10, 2) NOT NULL,
    benefits TEXT NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1
);

CREATE TABLE trainers (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL UNIQUE,
    specialization VARCHAR(150) NOT NULL,
    experience_years INT NOT NULL DEFAULT 1,
    salary DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    bio TEXT NOT NULL,
    CONSTRAINT fk_trainer_user FOREIGN KEY (user_id) REFERENCES auth_user(id) ON DELETE CASCADE
);

CREATE TABLE members (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL UNIQUE,
    member_code VARCHAR(20) NOT NULL UNIQUE,
    age INT NOT NULL,
    gender ENUM('Male', 'Female', 'Other') NOT NULL DEFAULT 'Other',
    address VARCHAR(255) NOT NULL DEFAULT '',
    joining_date DATE NOT NULL,
    trainer_id BIGINT NULL,
    plan_id BIGINT NULL,
    membership_start_date DATE NULL,
    membership_end_date DATE NULL,
    membership_status ENUM('Active', 'Expired', 'Pending') NOT NULL DEFAULT 'Pending',
    CONSTRAINT fk_member_user FOREIGN KEY (user_id) REFERENCES auth_user(id) ON DELETE CASCADE,
    CONSTRAINT fk_member_trainer FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE SET NULL,
    CONSTRAINT fk_member_plan FOREIGN KEY (plan_id) REFERENCES membership_plans(id) ON DELETE SET NULL
);

CREATE TABLE payments (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    member_id BIGINT NOT NULL,
    plan_id BIGINT NULL,
    amount DECIMAL(10, 2) NOT NULL,
    payment_date DATE NOT NULL,
    payment_method ENUM('Cash', 'UPI', 'Card') NOT NULL,
    transaction_id VARCHAR(120) NOT NULL,
    status ENUM('Pending', 'Completed') NOT NULL DEFAULT 'Pending',
    confirmed_by BIGINT NULL,
    confirmed_at DATETIME(6) NULL,
    receipt_number VARCHAR(50) NOT NULL UNIQUE,
    notes VARCHAR(255) NOT NULL DEFAULT '',
    CONSTRAINT fk_pay_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE,
    CONSTRAINT fk_pay_plan FOREIGN KEY (plan_id) REFERENCES membership_plans(id) ON DELETE SET NULL,
    CONSTRAINT fk_pay_confirmer FOREIGN KEY (confirmed_by) REFERENCES auth_user(id) ON DELETE SET NULL
);

CREATE TABLE workout_plans (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    member_id BIGINT NOT NULL,
    trainer_id BIGINT NOT NULL,
    title VARCHAR(150) NOT NULL,
    goal VARCHAR(200) NOT NULL DEFAULT '',
    exercise_name VARCHAR(150) NOT NULL,
    sets INT NOT NULL DEFAULT 3,
    repetitions VARCHAR(30) NOT NULL DEFAULT '10-12',
    duration_minutes INT NOT NULL DEFAULT 30,
    rest_seconds INT NOT NULL DEFAULT 60,
    schedule_day VARCHAR(20) NOT NULL DEFAULT 'Monday',
    is_completed TINYINT(1) NOT NULL DEFAULT 0,
    completed_at DATETIME(6) NULL,
    CONSTRAINT fk_wk_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE,
    CONSTRAINT fk_wk_trainer FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);

CREATE TABLE diet_plans (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    member_id BIGINT NOT NULL,
    trainer_id BIGINT NOT NULL,
    meal_category ENUM('Breakfast', 'Lunch', 'Dinner', 'Snacks') NOT NULL,
    meal_name VARCHAR(150) NOT NULL,
    food_items TEXT NOT NULL,
    quantity VARCHAR(80) NOT NULL,
    calories INT NOT NULL DEFAULT 0,
    protein_grams DECIMAL(6, 1) NOT NULL DEFAULT 0.0,
    notes VARCHAR(255) NOT NULL DEFAULT '',
    CONSTRAINT fk_diet_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE,
    CONSTRAINT fk_diet_trainer FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);

CREATE TABLE attendance (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    member_id BIGINT NOT NULL,
    date DATE NOT NULL,
    check_in_time TIME NOT NULL,
    check_out_time TIME NULL,
    notes VARCHAR(255) NOT NULL DEFAULT '',
    UNIQUE KEY uq_member_daily_attendance (member_id, date),
    CONSTRAINT fk_att_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
);

CREATE TABLE fitness_progress (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    member_id BIGINT NOT NULL,
    recorded_date DATE NOT NULL,
    weight_kg DECIMAL(5, 2) NOT NULL,
    height_cm DECIMAL(5, 2) NOT NULL,
    bmi DECIMAL(4, 1) NOT NULL,
    body_fat_pct DECIMAL(4, 1) NULL,
    chest_cm DECIMAL(5, 1) NULL,
    waist_cm DECIMAL(5, 1) NULL,
    arm_cm DECIMAL(5, 1) NULL,
    notes VARCHAR(255) NOT NULL DEFAULT '',
    CONSTRAINT fk_prog_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
);

CREATE TABLE notifications (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    title VARCHAR(150) NOT NULL,
    message TEXT NOT NULL,
    category ENUM('membership', 'payment', 'workout', 'diet', 'general') NOT NULL DEFAULT 'general',
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL,
    CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES auth_user(id) ON DELETE CASCADE
);
