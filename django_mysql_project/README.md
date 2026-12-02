# IronPeak Gym Management System — Django + MySQL Source & Setup Guide

> **Status: legacy, unfinished, and unused.** The running application is the
> React + Express + SQLite app in the repository root. This folder is a parallel
> Django/MySQL draft that cannot start as committed: it has no `manage.py`, no
> `__init__.py`/`wsgi.py`/`asgi.py`, no app config or migrations, and the
> `registration/login.html` / `registration/register.html` templates are missing.
> Keep it for reference only.

This directory contains the Python Django + MySQL relational schema, models, forms, RBAC decorators, views, URLs, and Bootstrap 5 templates alongside the live Node/React application running on port 3000.

## 1. Install Dependencies

```bash
cd django_mysql_project
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

## 2. Create the MySQL Database

```bash
mysql -u root -p < schema.sql
```

Configure environment variables in `.env`:

```env
DJANGO_SECRET_KEY=your-secret-key
MYSQL_DATABASE=ironpeak_gym
MYSQL_USER=root
MYSQL_PASSWORD=your-mysql-password
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
```

## 3. Run Migrations & Start Server

```bash
python manage.py makemigrations core
python manage.py migrate
python manage.py runserver 0.0.0.0:8000
```

## 4. Sample Login Credentials (Live Preview App)

- **Admin**: `admin@ironpeak.gym` / `Admin@123`
- **Trainer**: `trainer@ironpeak.gym` / `Trainer@123`
- **Member**: `member@ironpeak.gym` / `Member@123`
