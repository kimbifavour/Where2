# Where 2

A crowd-sourcing web app for finding available university resources: study areas, computer labs, printers and cafeterias. Students report a resource's current condition (for example "Quiet" or "Many PCs free"). Other students confirm or dispute those reports, and the app uses them to show the status of each resource and to recommend where to go.

Built with Node.js, Express 5, EJS templates and MySQL.

**Authors:** Alhaji Sesay, Favor Kimbi, Fatima Al-Amine

---

## 1. Requirements

| Software | Version                       |
| -------- | ----------------------------- |
| Node.js  | 18 or later (developed on 22) |
| npm      | Comes with Node.js            |

You don't need to install MySQL. The database is already hosted on Railway (see section 3).

---

## 2. Installation

Open a terminal in the project root folder and install the dependencies:

```bash
npm install
```

---

## 3. Database

The MySQL database is **already deployed on Railway**, with the full schema and sample data loaded:

| What                         | Count |
| ---------------------------- | ----- |
| Categories                   | 4     |
| Resources                    | 15    |
| Sample reports               | 9     |
| Votes on reports             | 4     |
| Triggers (block self-voting) | 2     |

**No database setup is needed.** The app connects to it with the details in the `.env` file.

The SQL used to build it is in `db/`, for reference:

| File            | What it does                                                      |
| --------------- | ----------------------------------------------------------------- |
| `db/schema.sql` | Creates the `where2` database, all tables and the two triggers    |
| `db/seed.sql`   | Adds the categories, their condition options and the 15 resources |

To run the app against your own MySQL server instead, see section 9.

---

## 4. Configuration

The connection details for the Railway database are in the **`.env` file in the project root folder**, included with this submission. Nothing needs to be changed.

`.env` is a plain text file with one `NAME=value` setting per line. The app reads it when it starts. It uses these settings:

| Setting               | Purpose                                | Default if not set           |
| --------------------- | -------------------------------------- | ---------------------------- |
| `DB_HOST`             | MySQL server address (Railway)         | `localhost`                  |
| `DB_PORT`             | MySQL port                             | `3306`                       |
| `DB_USER`             | MySQL user                             | `root`                       |
| `DB_PASSWORD`         | MySQL password                         | _(empty)_                    |
| `DB_NAME`             | Database name                          | `where2`                     |
| `SESSION_SECRET`      | Signs login cookies                    | a built-in development value |
| `PORT`                | Port for the web server                | `3000`                       |
| `ADMIN_REQUESTS_FILE` | Where admin access requests are stored | `data/admin-requests.json`   |

> On macOS and Linux, files starting with a dot are hidden. If you don't see `.env`, show hidden files (in Finder, press **Cmd + Shift + .**) or run `ls -a` in the terminal.

---

## 5. Running the app

```bash
npm start
```

Then open **http://localhost:3000**.

The terminal should show:

```
Server running on http://localhost:3000
Database connection: OK
```

The server runs on your computer, and the data comes from the Railway database over the internet.

If it says `Database connection: unavailable`, see section 8. Without a database the resource list falls back to built-in demo data, but you can't log in or register.

To restart automatically when code changes (for development), run `npm run dev`.

---

## 6. Using the app

1. Go to **http://localhost:3000/register** and create an account.
2. Logging in takes you to the main pages, which are listed in the side navigation:

| Page            | URL                | What it does                                                                                 |
| --------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| Dashboard       | `/dashboard`       | Status summary and chart for all resources. You can submit a new report from here.           |
| Resources       | `/resources`       | Browse and filter resources, view their details and the campus map                           |
| Reports         | `/reports`         | Confirm or dispute other students' reports (one vote per report; you can't vote on your own) |
| Recommendations | `/recommendations` | Recommends resources that match your chosen preferences and recent conditions                |
| My profile      | `/profile`         | Your account, activity, and a button to request admin access                                 |
| Admin           | `/admin`           | Admins only (see below)                                                                      |

### Administrator features

Admins are regular user accounts with the `admin` role. New accounts are always regular users. An admin can:

- add, edit, deactivate and reactivate resources
- hide or restore reports (moderation)
- make other users admins or remove their admin access
- approve or deny admin access requests

Every admin action is checked on the server. A regular user who calls an admin endpoint directly, for example to add a resource, gets `403 Admins only.`

**To try the admin features**, register your own account and then run this in the project folder to make it an admin:

```bash
npm run make-admin -- your@email.com
```

This changes the role on the Railway database. Log out and back in, and an **Admin** link appears in the navigation. From then on, admins can promote other users from the admin page. Regular users can also ask for access with **Request admin access** on their profile, and an admin approves or denies the request on the admin page.

**To check that only admins have access:** log in as a regular account in a private browser window. The Admin link is missing, and opening `/admin` sends you back to the Dashboard.

---

## 7. Project structure

```
server.js              Express app: page routes and JSON API
authRoutes/auth.js     Register, login, logout
db/database.js         MySQL connection pool (defaults, or .env if present)
db/adminRequests.js    Storage for admin access requests
db/schema.sql          Database schema
db/seed.sql            Sample data
db/migrations/         Optional extra SQL (admin_requests table, see below)
scripts/make-admin.js  Makes an existing account an admin
public/views/          EJS page templates
public/js/             Browser scripts for each page
public/css/            Stylesheets
```

---

## 8. Troubleshooting

| Problem                                     | Fix                                                                                                                                             |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Database connection: unavailable`          | Check your internet connection, and that `.env` is in the project root folder, next to `server.js`                                              |
| `Access denied for user 'root'@'localhost'` | The app can't find `.env`, so it is trying a local MySQL instead. Make sure `.env` is in the project root folder                                |
| `ETIMEDOUT` or `ECONNREFUSED`               | The network is blocking the connection to Railway (some campus or corporate Wi-Fi blocks unusual ports). Try another network or a phone hotspot |
| `EADDRINUSE`                                | Port 3000 is in use. Add `PORT=3001` to `.env` and open http://localhost:3001                                                                   |
| No Admin link after `make-admin`            | Log out and back in                                                                                                                             |

### Note on admin requests

By default, admin access requests are saved in `data/admin-requests.json`, so no extra database table is needed. If you'd rather keep them in MySQL, run `db/migrations/001_admin_requests.sql` once. The app detects the table and uses it automatically.

---

## 9. Optional: running with a local MySQL database

Use this only if you want your own copy of the database instead of the Railway one. You'll need MySQL 8.0 or later.

1. Create the database and load the sample data:

   ```bash
   mysql -u root -p < db/schema.sql
   mysql -u root -p < db/seed.sql
   ```

   In MySQL Workbench, open each file and run it with **Query → Execute (All or Selection)**, starting with `schema.sql`.

2. In `.env`, change the `DB_*` settings to your local server, for example:

   ```
   DB_HOST=localhost
   DB_PORT=3306
   DB_USER=root
   DB_PASSWORD=your-mysql-password
   DB_NAME=where2
   ```

3. Run `npm start` as in section 5.

**Notes**

- `schema.sql` starts with `CREATE DATABASE where2`, so it fails if a `where2` database already exists. To start again, run `DROP DATABASE where2;` first.
- The sample reports in `seed.sql` are linked to specific team accounts, which a fresh database doesn't have. They're skipped without an error, so a local copy starts with the 15 resources and no reports.
- If creating the triggers fails because binary logging is enabled, run `SET GLOBAL log_bin_trust_function_creators = 1;` as a MySQL admin, then run `schema.sql` again.
