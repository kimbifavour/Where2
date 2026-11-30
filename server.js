const express = require('express');
const session = require('express-session');
const path = require('path');
const dotenv = require('dotenv');
const authRoutes = require('./authRoutes/auth');
const { testConnection, query, pool } = require('./db/database');
const adminRequests = require('./db/adminRequests');

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'public', 'views'));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'where2-dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: false,
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000,
    },
  })
);

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

const fallbackResources = [
  {
    id: 1,
    name: 'Main Library',
    building: 'Jafet Library',
    floor: '2nd Floor',
    category_name: 'Study Area',
    description: 'Large study hall with quiet zones and plenty of tables.',
    capacity: 80,
    features: 'wifi, outlets, quiet zone',
    condition_label: 'Noise / crowd level',
    condition_code: 'quiet',
    latest_condition: 'Quiet',
    latest_comment: 'Very quiet and spacious.',
  },
  {
    id: 2,
    name: 'Computer Lab A',
    building: 'Bliss Hall',
    floor: '1st Floor',
    category_name: 'Computer Lab',
    description: 'General-purpose computer lab with Windows machines.',
    capacity: 40,
    features: 'windows, printing',
    condition_label: 'Computer availability',
    condition_code: 'many_free',
    latest_condition: 'Many PCs free',
    latest_comment: 'Several computers are available right now.',
  },
  {
    id: 3,
    name: 'Library Printer P2',
    building: 'Jafet Library',
    floor: 'Ground',
    category_name: 'Printer',
    description: 'Self-service printer and copier.',
    features: 'color, duplex, scan',
    condition_label: 'Printer status',
    condition_code: 'working',
    latest_condition: 'Working',
    latest_comment: 'Printer is functioning properly.',
  },
  {
    id: 4,
    name: 'Central Cafeteria',
    building: 'West Hall',
    floor: 'Ground',
    category_name: 'Cafeteria',
    description: 'Main cafeteria serving hot meals and coffee.',
    capacity: 150,
    features: 'hot meals, vegetarian',
    condition_label: 'Waiting time',
    condition_code: 'short_wait',
    latest_condition: 'Short wait',
    latest_comment: 'The queue is moving steadily.',
  },
];

async function fetchResourcesFromDb() {
  const [rows] = await query(`
    SELECT
      r.id,
      r.name,
      r.building,
      r.floor,
      r.description,
      r.capacity,
      r.features,
      c.name AS category_name,
      c.condition_label,
      rp.id AS report_id,
      rp.comment AS report_comment,
      co.label AS condition_name,
      co.score AS condition_score,
      TIMESTAMPDIFF(
        SECOND, rp.created_at, NOW()
      ) / 60 AS age_minutes,
      COALESCE(v.confirm_count, 0) AS confirms,
      COALESCE(v.dispute_count, 0) AS disputes
    FROM resources r
    JOIN categories c
      ON c.id = r.category_id
    LEFT JOIN reports rp
      ON rp.resource_id = r.id
      AND rp.is_hidden = FALSE
      AND rp.created_at >= NOW() - INTERVAL ? MINUTE
      AND rp.created_at <= NOW()
    LEFT JOIN condition_options co
      ON co.id = rp.condition_id
    LEFT JOIN (
      SELECT
        report_id,
        SUM(vote = 'confirm') AS confirm_count,
        SUM(vote = 'dispute') AS dispute_count
      FROM report_votes
      GROUP BY report_id
    ) v ON v.report_id = rp.id
    WHERE r.is_active = TRUE
    ORDER BY r.name ASC, rp.created_at DESC, rp.id DESC
  `, [ACTIVE_REPORT_MINUTES]);

  const groupedResources = new Map();

  for (const row of rows) {
    if (!groupedResources.has(row.id)) {
      groupedResources.set(row.id, {
        id: row.id,
        name: row.name,
        building: row.building,
        floor: row.floor,
        description: row.description,
        capacity: row.capacity,
        features: row.features,
        category_name: row.category_name,
        condition_label: row.condition_label,
        observations: [],
      });
    }

    if (row.report_id !== null) {
      groupedResources.get(row.id).observations.push(row);
    }
  }

  return Array.from(groupedResources.values()).map(
    (resource) => {
      const { observations, ...details } = resource;

      const score = calculateWeightedScore(observations);
      const latestReport = observations[0];

      return {
        ...details,
        avg_score: score,
        status: statusFromScore(score),
        report_count: observations.length,
        latest_condition: latestReport
          ? latestReport.condition_name
          : null,
        latest_comment: latestReport
          ? latestReport.report_comment
          : null,
      };
    }
  );
}

app.get('/health', (req, res) => {
  res.json({ ok: true, status: 'healthy' });
});

app.get('/api/health', async (req, res) => {
  const databaseReady = await testConnection();
  res.json({ ok: true, database: databaseReady });
});

app.get('/api/resources', requireSession, async (req, res) => {
  try {
    const resources = await fetchResourcesFromDb();

    res.json({
      ok: true,
      resources
    });
  } catch (error) {
    console.error('Resources error:', error);

    res.status(503).json({
      ok: false,
      message: 'Campus resources are unavailable right now.'
    });
  }
});

app.get('/api/categories', requireSession, async (req, res) => {
  try {
    const [rows] = await query(`
      SELECT id, code, name, condition_label
      FROM categories
      ORDER BY name ASC
    `);

    res.json({
      ok: true,
      categories: rows
    });
  } catch (error) {
    console.error('Categories error:', error);

    res.status(503).json({
      ok: false,
      message: 'Resource categories are unavailable right now.'
    });
  }
});

function requireSession(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ ok: false, message: 'Please sign in to continue.' });
  }
  next();
}

app.get('/api/reports', requireSession, async (req, res) => {
  try {
    const [rows] = await query(`
      SELECT rp.id,
             rp.resource_id,
             rp.comment,
             UNIX_TIMESTAMP(rp.created_at) AS report_epoch,
             rp.user_id,
             r.name AS resource_name,
             r.building,
             c.name AS category_name,
             co.label AS condition_name,
             u.name AS reporter_name,
             SUM(CASE WHEN rv.vote = 'confirm' THEN 1 ELSE 0 END) AS confirm_count,
             SUM(CASE WHEN rv.vote = 'dispute' THEN 1 ELSE 0 END) AS dispute_count,
             MAX(CASE WHEN rv.user_id = ? THEN rv.vote ELSE NULL END) AS current_user_vote
      FROM reports rp
      JOIN resources r ON r.id = rp.resource_id
      JOIN categories c ON c.id = rp.category_id
      JOIN condition_options co ON co.id = rp.condition_id AND co.category_id = rp.category_id
      JOIN users u ON u.id = rp.user_id
      LEFT JOIN report_votes rv ON rv.report_id = rp.id
      WHERE rp.is_hidden = FALSE
      GROUP BY rp.id, rp.resource_id, rp.comment, rp.created_at, rp.user_id,
               r.name, r.building, c.name, co.label, u.name
      ORDER BY rp.created_at DESC
      LIMIT 100
    `, [req.session.user.id]);

    const reports = rows.map((report) => ({
      ...report,
      created_at: report.report_epoch == null
        ? null
        : new Date(Number(report.report_epoch) * 1000).toISOString(),
      confirm_count: Number(report.confirm_count || 0),
      dispute_count: Number(report.dispute_count || 0),
      is_own_report: Number(report.user_id) === Number(req.session.user.id),
    }));

    res.json({ ok: true, reports });
  } catch (error) {
    console.error('List reports error:', error);
    res.status(500).json({ ok: false, message: 'Could not load reports.' });
  }
});

app.post('/api/reports/:reportId/vote', requireSession, async (req, res) => {
  const reportId = Number(req.params.reportId);
  const vote = String(req.body && req.body.vote || '').trim().toLowerCase();

  if (!Number.isInteger(reportId) || reportId < 1) {
    return res.status(400).json({ ok: false, message: 'Invalid report.' });
  }
  if (!['confirm', 'dispute'].includes(vote)) {
    return res.status(400).json({ ok: false, message: 'Vote must be confirm or dispute.' });
  }

  try {
    const [reports] = await query(
      'SELECT id, user_id, is_hidden FROM reports WHERE id = ?',
      [reportId]
    );
    const report = reports[0];

    if (!report) {
      return res.status(404).json({ ok: false, message: 'Report not found.' });
    }
    if (report.is_hidden) {
      return res.status(404).json({ ok: false, message: 'Report is no longer available.' });
    }
    if (Number(report.user_id) === Number(req.session.user.id)) {
      return res.status(403).json({ ok: false, message: 'You cannot vote on your own report.' });
    }

    await query(`
      INSERT INTO report_votes (user_id, report_id, vote)
      VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE vote = VALUES(vote)
    `, [req.session.user.id, reportId, vote]);

    const [[totals]] = await query(`
      SELECT
        SUM(CASE WHEN vote = 'confirm' THEN 1 ELSE 0 END) AS confirm_count,
        SUM(CASE WHEN vote = 'dispute' THEN 1 ELSE 0 END) AS dispute_count,
        MAX(CASE WHEN user_id = ? THEN vote ELSE NULL END) AS current_user_vote
      FROM report_votes
      WHERE report_id = ?
    `, [req.session.user.id, reportId]);

    res.json({
      ok: true,
      report_id: reportId,
      confirm_count: Number(totals.confirm_count || 0),
      dispute_count: Number(totals.dispute_count || 0),
      current_user_vote: totals.current_user_vote,
      message: `Vote changed to ${vote}.`,
    });
  } catch (error) {
    if (error.sqlState === '45000' || /self-vot|cannot vote/i.test(error.message)) {
      return res.status(403).json({ ok: false, message: 'You cannot vote on your own report.' });
    }
    console.error('Vote error:', error);
    res.status(500).json({ ok: false, message: 'Could not save your vote.' });
  }
});

// A report counts as "active" (current) for this many minutes after it is submitted.
const ACTIVE_REPORT_MINUTES = 120;

// Average condition score (0..100) of a resource's active reports -> status bucket.
function statusFromScore(score) {
  if (score === null || score === undefined) return 'unknown';
  const value = Number(score);
  if (value >= 67) return 'favorable';
  if (value >= 34) return 'moderate';
  return 'unfavorable';
}

function calculateReportWeight(ageMinutes, confirms = 0, disputes = 0) {
  const age = Math.max(0, Number(ageMinutes) || 0);
  const confirmCount = Math.max(0, Number(confirms) || 0);
  const disputeCount = Math.max(0, Number(disputes) || 0);

  const freshnessWeight = 1 / (1 + age / 30);
  const voteWeight = (1 + confirmCount) / (1 + disputeCount);

  return freshnessWeight * voteWeight;
}

function calculateWeightedScore(observations) {
  let weightedTotal = 0;
  let totalWeight = 0;

  for (const observation of observations) {
    if (
      observation.condition_score == null ||
      observation.age_minutes == null
    ) {
      continue;
    }

    const score = Number(observation.condition_score);
    const age = Number(observation.age_minutes);

    if (
      !Number.isFinite(score) ||
      !Number.isFinite(age) ||
      score < 0 ||
      score > 100 ||
      age < 0 ||
      age > ACTIVE_REPORT_MINUTES
    ) {
      continue;
    }

    const weight = calculateReportWeight(
      age,
      observation.confirms,
      observation.disputes
    );

    weightedTotal += score * weight;
    totalWeight += weight;
  }

  return totalWeight > 0
    ? Math.round(weightedTotal / totalWeight)
    : null;
}

async function buildDashboardSummary() {
  const [rows] = await query(`
    SELECT
      r.id,
      r.name,
      r.building,
      c.name AS category_name,
      rp.id AS report_id,
      co.label AS condition_name,
      co.score AS condition_score,
      UNIX_TIMESTAMP(rp.created_at) AS report_epoch,
      TIMESTAMPDIFF(
        SECOND, rp.created_at, NOW()
      ) / 60 AS age_minutes,
      COALESCE(v.confirm_count, 0) AS confirms,
      COALESCE(v.dispute_count, 0) AS disputes
    FROM resources r
    JOIN categories c
      ON c.id = r.category_id
    LEFT JOIN reports rp
      ON rp.resource_id = r.id
      AND rp.is_hidden = FALSE
      AND rp.created_at >= NOW() - INTERVAL ? MINUTE
      AND rp.created_at <= NOW()
    LEFT JOIN condition_options co
      ON co.id = rp.condition_id
    LEFT JOIN (
      SELECT
        report_id,
        SUM(vote = 'confirm') AS confirm_count,
        SUM(vote = 'dispute') AS dispute_count
      FROM report_votes
      GROUP BY report_id
    ) v ON v.report_id = rp.id
    WHERE r.is_active = TRUE
    ORDER BY c.name ASC, r.name ASC,
             rp.created_at DESC, rp.id DESC
  `, [ACTIVE_REPORT_MINUTES]);

  const groupedResources = new Map();

  for (const row of rows) {
    if (!groupedResources.has(row.id)) {
      groupedResources.set(row.id, {
        id: row.id,
        name: row.name,
        building: row.building,
        category_name: row.category_name,
        observations: [],
      });
    }

    if (row.report_id !== null) {
      groupedResources.get(row.id).observations.push(row);
    }
  }

  const resources = Array.from(groupedResources.values()).map(
    (resource) => {
      const observations = resource.observations;
      const avgScore = calculateWeightedScore(observations);
      const latestReport = observations[0];

      return {
        id: resource.id,
        name: resource.name,
        building: resource.building,
        category_name: resource.category_name,
        report_count: observations.length,
        avg_score: avgScore,
        status: statusFromScore(avgScore),
        latest_condition: latestReport
          ? latestReport.condition_name
          : null,
        last_report_at: latestReport
          ? new Date(
              Number(latestReport.report_epoch) * 1000
            ).toISOString()
          : null,
      };
    }
  );

  const byCategory = new Map();

  resources.forEach((resource) => {
    if (!byCategory.has(resource.category_name)) {
      byCategory.set(resource.category_name, {
        category: resource.category_name,
        favorable: 0,
        moderate: 0,
        unfavorable: 0,
        unknown: 0,
      });
    }

    byCategory.get(resource.category_name)[resource.status] += 1;
  });

  const byRecency = (a, b) =>
    new Date(b.last_report_at) - new Date(a.last_report_at);

  return {
    active_window_minutes: ACTIVE_REPORT_MINUTES,
    generated_at: new Date().toISOString(),

    counts: {
      active_resources: resources.length,

      active_reports: resources.reduce(
        (total, resource) => total + resource.report_count,
        0
      ),

      observed_resources: resources.filter(
        (resource) => resource.report_count > 0
      ).length,
    },

    recent: resources
      .filter((r) => r.report_count > 0)
      .sort(byRecency),

    favorable: resources
      .filter((r) => r.status === 'favorable')
      .sort(byRecency),

    unfavorable: resources
      .filter((r) => r.status === 'unfavorable')
      .sort(byRecency),

    by_category: Array.from(byCategory.values()),
  };
}

app.get('/api/dashboard', requireSession, async (req, res) => {
  try {
    res.json({ ok: true, ...(await buildDashboardSummary()) });
  } catch (error) {
    console.error('Dashboard error:', error);
    res.status(503).json({ ok: false, message: 'Dashboard data is unavailable right now.' });
  }
});

app.get('/api/report-options', requireSession, async (req, res) => {
  try {
    const [resources] = await query(`
      SELECT r.id, r.name, r.building, r.category_id, c.name AS category_name, c.condition_label
      FROM resources r
      JOIN categories c ON c.id = r.category_id
      WHERE r.is_active = TRUE
      ORDER BY c.name ASC, r.name ASC
    `);
    const [conditions] = await query(
      'SELECT id, category_id, label FROM condition_options ORDER BY category_id, sort_order'
    );
    res.json({ ok: true, resources, conditions });
  } catch (error) {
    console.error('Report options error:', error);
    res.status(503).json({ ok: false, message: 'Could not load the report form.' });
  }
});

app.get('/api/campus-map', requireSession, async (req, res) => {
  try {
    const [rows] = await query(`
      SELECT
        r.id AS resource_id,
        r.building,
        rp.id AS report_id,
        co.score AS condition_score,
        TIMESTAMPDIFF(
          SECOND, rp.created_at, NOW()
        ) / 60 AS age_minutes,
        COALESCE(v.confirm_count, 0) AS confirms,
        COALESCE(v.dispute_count, 0) AS disputes
      FROM resources r
      LEFT JOIN reports rp
        ON rp.resource_id = r.id
        AND rp.is_hidden = FALSE
        AND rp.created_at >= NOW() - INTERVAL ? MINUTE
        AND rp.created_at <= NOW()
      LEFT JOIN condition_options co
        ON co.id = rp.condition_id
      LEFT JOIN (
        SELECT
          report_id,
          SUM(vote = 'confirm') AS confirm_count,
          SUM(vote = 'dispute') AS dispute_count
        FROM report_votes
        GROUP BY report_id
      ) v ON v.report_id = rp.id
      WHERE r.is_active = TRUE
      ORDER BY r.building, r.id
    `, [ACTIVE_REPORT_MINUTES]);

    const resources = new Map();

    for (const row of rows) {
      if (!resources.has(row.resource_id)) {
        resources.set(row.resource_id, {
          building: row.building,
          observations: [],
        });
      }

      if (row.report_id !== null) {
        resources.get(row.resource_id).observations.push(row);
      }
    }

    const buildings = new Map();

    for (const resource of resources.values()) {
      if (!buildings.has(resource.building)) {
        buildings.set(resource.building, {
          name: resource.building,
          resourceCount: 0,
          observedResources: 0,
          totalScore: 0,
        });
      }

      const building = buildings.get(resource.building);

      building.resourceCount++;

      const resourceScore = calculateWeightedScore(resource.observations);

      if (resourceScore !== null) {
        building.observedResources++;
        building.totalScore += resourceScore;
      }
    }

    const results = [...buildings.values()].map(building => {
      const score = building.observedResources > 0
        ? Math.round(
            building.totalScore / building.observedResources
          )
        : null;

      return {
        name: building.name,
        resourceCount: building.resourceCount,
        observedResources: building.observedResources,
        score,
        status: statusFromScore(score),
      };
    });

    res.json({
      ok: true,
      buildings: results,
    });

  } catch (error) {
    console.error('Campus map error:', error);

    res.status(500).json({
      ok: false,
      message: 'Could not load campus map information.',
    });
  }
});

app.get('/api/recommendations', requireSession, async (req, res) => {
  const categoryId = Number(req.query.category_id);
  const conditionId = Number(req.query.condition_id);
  const building = String(req.query.building || '').trim();

  if (
    !Number.isInteger(categoryId) ||
    categoryId < 1 ||
    !Number.isInteger(conditionId) ||
    conditionId < 1
  ) {
    return res.status(400).json({
      ok: false,
      message: 'Please select a valid category and condition.',
    });
  }

  try {
    const [preferences] = await query(`
      SELECT label, score
      FROM condition_options
      WHERE id = ? AND category_id = ?
    `, [conditionId, categoryId]);

    if (!preferences.length) {
      return res.status(400).json({
        ok: false,
        message: 'The selected condition does not match this category.',
      });
    }

    const preference = preferences[0];

    const [rows] = await query(`
      SELECT
        r.id,
        r.name,
        r.building,
        r.floor,
        r.description,
        c.name AS category_name,
        rp.id AS report_id,
        co.score AS condition_score,
        TIMESTAMPDIFF(
          SECOND, rp.created_at, NOW()
        ) / 60 AS age_minutes,
        COALESCE(v.confirm_count, 0) AS confirms,
        COALESCE(v.dispute_count, 0) AS disputes
      FROM resources r
      JOIN categories c ON c.id = r.category_id
      LEFT JOIN reports rp
        ON rp.resource_id = r.id
        AND rp.is_hidden = FALSE
        AND rp.created_at >= NOW() - INTERVAL ? MINUTE
        AND rp.created_at <= NOW()
      LEFT JOIN condition_options co
        ON co.id = rp.condition_id
      LEFT JOIN (
        SELECT
          report_id,
          SUM(vote = 'confirm') AS confirm_count,
          SUM(vote = 'dispute') AS dispute_count
        FROM report_votes
        GROUP BY report_id
      ) v ON v.report_id = rp.id
      WHERE r.is_active = TRUE
        AND r.category_id = ?
        AND (? = '' OR r.building = ?)
      ORDER BY r.name
    `, [
      ACTIVE_REPORT_MINUTES,
      categoryId,
      building,
      building
    ]);

    const grouped = new Map();

    for (const row of rows) {
      if (!grouped.has(row.id)) {
        grouped.set(row.id, {
          id: row.id,
          name: row.name,
          building: row.building,
          floor: row.floor,
          description: row.description,
          category: row.category_name,
          reportCount: 0,
          totalWeight: 0,
          weightedMatch: 0,
        });
      }

      const resource = grouped.get(row.id);

      if (row.report_id !== null) {
        const weight = calculateReportWeight(
          row.age_minutes,
          row.confirms,
          row.disputes
        );

        const match = 100 - Math.abs(
          Number(row.condition_score) -
          Number(preference.score)
        );

        resource.reportCount++;
        resource.totalWeight += weight;
        resource.weightedMatch += match * weight;
      }
    }

    const recommendations = [...grouped.values()].map(resource => {
      const score = resource.totalWeight > 0
        ? Math.round(resource.weightedMatch / resource.totalWeight)
        : null;

      return {
        id: resource.id,
        name: resource.name,
        building: resource.building,
        floor: resource.floor,
        description: resource.description,
        category: resource.category,
        reportCount: resource.reportCount,
        score,
        explanation: score === null
          ? 'No recent reports. Current conditions are unknown.'
          : `${score}% match for "${preference.label}", based on ${resource.reportCount} recent report(s), weighted by freshness and community votes.`,
      };
    });

    recommendations.sort(
      (a, b) => (b.score ?? -1) - (a.score ?? -1)
    );

    res.json({
      ok: true,
      recommendations,
    });

  } catch (error) {
    console.error('Recommendations error:', error);

    res.status(500).json({
      ok: false,
      message: 'Could not load recommendations.',
    });
  }
});

app.post('/api/reports', requireSession, async (req, res) => {
  const body = req.body || {};
  const resourceId = Number(body.resource_id);
  const conditionId = Number(body.condition_id);
  const comment = String(body.comment || '').trim();
  const userId = req.session.user.id;

  if (!Number.isInteger(resourceId) || resourceId < 1) {
    return res.status(400).json({
      ok: false,
      message: 'Please choose a resource.',
    });
  }

  if (!Number.isInteger(conditionId) || conditionId < 1) {
    return res.status(400).json({
      ok: false,
      message: 'Please choose a condition.',
    });
  }

  if (comment.length > 500) {
    return res.status(400).json({
      ok: false,
      message: 'Comments can be at most 500 characters.',
    });
  }

  let connection;
  let reportId;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [users] = await connection.execute(`
      SELECT id
      FROM users
      WHERE id = ?
      FOR UPDATE
    `, [userId]);

    if (!users.length) {
      await connection.rollback();

      return res.status(401).json({
        ok: false,
        message: 'Please sign in again.',
      });
    }

    const [resources] = await connection.execute(`
      SELECT id, category_id
      FROM resources
      WHERE id = ? AND is_active = TRUE
    `, [resourceId]);

    if (!resources.length) {
      await connection.rollback();

      return res.status(404).json({
        ok: false,
        message: 'That resource is not available.',
      });
    }

    const resource = resources[0];

    const [conditions] = await connection.execute(`
      SELECT id
      FROM condition_options
      WHERE id = ? AND category_id = ?
    `, [conditionId, resource.category_id]);

    if (!conditions.length) {
      await connection.rollback();

      return res.status(400).json({
        ok: false,
        message: 'That condition does not apply to this resource.',
      });
    }

    const [recentReports] = await connection.execute(`
      SELECT
        CEIL(
          TIMESTAMPDIFF(
            SECOND,
            NOW(),
            DATE_ADD(created_at, INTERVAL 10 MINUTE)
          ) / 60
        ) AS remaining_minutes
      FROM reports
      WHERE user_id = ?
        AND resource_id = ?
        AND created_at > NOW() - INTERVAL 10 MINUTE
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE
    `, [userId, resourceId]);

    if (recentReports.length > 0) {
      const minutes = Math.max(
        1,
        Number(recentReports[0].remaining_minutes)
      );

      await connection.rollback();

      return res.status(429).json({
        ok: false,
        message: `You recently reported this resource. Please wait approximately ${minutes} more minute(s) before submitting another report.`,
      });
    }

    const [result] = await connection.execute(`
      INSERT INTO reports (
        user_id,
        resource_id,
        category_id,
        condition_id,
        comment
      )
      VALUES (?, ?, ?, ?, ?)
    `, [
      userId,
      resourceId,
      resource.category_id,
      conditionId,
      comment || null,
    ]);

    reportId = result.insertId;

    await connection.commit();

  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Rollback error:', rollbackError);
      }
    }

    console.error('Create report error:', error);

    return res.status(500).json({
      ok: false,
      message: 'Could not save your report.',
    });

  } finally {
    if (connection) {
      connection.release();
    }
  }

  let dashboard = null;

  try {
    dashboard = await buildDashboardSummary();
  } catch (error) {
    console.error('Dashboard refresh error:', error);
  }

  res.status(201).json({
    ok: true,
    report_id: reportId,
    message: 'Thanks! Your report was added.',
    dashboard,
  });
});

function renderAuthPage(res, req, page, title) {
  // Show the page even when someone is already signed in, so you can switch
  // accounts. Previously this silently redirected, leaving the old account
  // (e.g. an admin) signed in while it looked like a different user.

  const messages = {
    'missing-registration-fields': 'Please fill in your name, email, and password.',
    'password-too-short': 'Your password must be at least 6 characters.',
    'email-already-registered': 'An account with that email already exists.',
    'registration-unavailable': 'We could not create your account right now. Please try again.',
    'missing-login-fields': 'Please enter your email and password.',
    'invalid-credentials': 'Invalid email or password.',
    'login-unavailable': 'We could not log you in right now. Please try again.',
  };

  const current = req.session.user;
  const signedInNotice = current
    ? `You are currently signed in as ${current.name}${current.role === 'admin' ? ' (admin)' : ''}. ${
      page === 'register' ? 'Creating an account' : 'Signing in'} here will sign them out and switch accounts.`
    : '';
  const message = messages[req.query.error] || signedInNotice;
  res.render(page, { title, message });
}

app.get('/login', (req, res) => {
  renderAuthPage(res, req, 'login', 'Login');
});

app.get('/register', (req, res) => {
  renderAuthPage(res, req, 'register', 'Create account');
});

app.get('/signup', (req, res) => {
  renderAuthPage(res, req, 'register', 'Create account');
});

app.get('/resources', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  res.render('resources', { title: 'Resources', user: req.session.user });
});

app.get('/resources/:resourceId', async (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }

  const resourceId = Number(req.params.resourceId);

  if (!Number.isInteger(resourceId) || resourceId < 1) {
    return res.status(404).send('Resource not found.');
  }

  try {
    const [resources] = await query(`
      SELECT
        r.id,
        r.name,
        r.building,
        r.floor,
        r.description,
        r.capacity,
        r.features,
        r.category_id,
        c.name AS category_name,
        c.condition_label
      FROM resources r
      JOIN categories c ON c.id = r.category_id
      WHERE r.id = ? AND r.is_active = TRUE
    `, [resourceId]);

    if (!resources.length) {
      return res.status(404).send('Resource not found.');
    }

    const resource = resources[0];

    const [reports] = await query(`
      SELECT
        rp.id,
        co.label AS condition_name,
        co.score AS condition_score,
        rp.comment,
        u.name AS reporter_name,
        TIMESTAMPDIFF(
          SECOND, rp.created_at, NOW()
        ) / 60 AS age_minutes,
        COALESCE(v.confirm_count, 0) AS confirms,
        COALESCE(v.dispute_count, 0) AS disputes
      FROM reports rp
      JOIN condition_options co ON co.id = rp.condition_id
      JOIN users u ON u.id = rp.user_id
      LEFT JOIN (
        SELECT
          report_id,
          SUM(vote = 'confirm') AS confirm_count,
          SUM(vote = 'dispute') AS dispute_count
        FROM report_votes
        GROUP BY report_id
      ) v ON v.report_id = rp.id
      WHERE rp.resource_id = ?
        AND rp.is_hidden = FALSE
        AND rp.created_at >= NOW() - INTERVAL ? MINUTE
        AND rp.created_at <= NOW()
      ORDER BY rp.created_at DESC, rp.id DESC
    `, [resourceId, ACTIVE_REPORT_MINUTES]);

    const score = calculateWeightedScore(reports);

    const [conditions] = await query(`
      SELECT id, label
      FROM condition_options
      WHERE category_id = ?
      ORDER BY sort_order
    `, [resource.category_id]);

    res.render('resource-details', {
      title: resource.name,
      user: req.session.user,
      resource,
      reports,
      conditions,
      score,
      status: statusFromScore(score),
    });

  } catch (error) {
    console.error('Resource details error:', error);

    res.status(500).send(
      'Could not load resource details. Please try again later.'
    );
  }
});

app.get('/dashboard', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  res.render('dashboard', { title: 'Dashboard', user: req.session.user });
});

app.get('/reports', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  res.render('reports', { title: 'Community reports', user: req.session.user });
});

app.get('/recommendations', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }

  res.render('recs', {
    title: 'Recommendations',
    user: req.session.user,
  });
});

// ---------------------------------------------------------------------------
// Admin access requests
// A regular user can ask for admin access from their profile; an existing
// admin approves or denies it on the admin page. One pending request per user.
// Storage lives in db/adminRequests.js (JSON file, or the optional
// admin_requests table if it exists); no schema change is required.
// ---------------------------------------------------------------------------

const ADMIN_REQUEST_MESSAGES = {
  sent: { tone: 'success', text: 'Your request was sent. An administrator will review it.' },
  pending: { tone: 'info', text: 'You already have a request waiting for review.' },
  'already-admin': { tone: 'info', text: 'You already have admin access.' },
  'reason-too-long': { tone: 'error', text: 'Please keep your reason to 500 characters or fewer.' },
  unavailable: { tone: 'error', text: 'Admin requests are not available right now. Please try again later.' },
};

function formatShortDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    : null;
}

// Refreshes the session role from the database (so an approval shows up
// without logging out) and loads the user's most recent admin request.
async function loadAdminRequestState(sessionUser) {
  const state = { available: true, latest: null };
  try {
    const [[row]] = await query('SELECT role FROM users WHERE id = ?', [sessionUser.id]);
    if (row) sessionUser.role = row.role;
  } catch (error) {
    console.warn('Role refresh failed:', error.message);
  }

  try {
    const latest = await adminRequests.latestForUser(sessionUser.id);
    state.latest = latest && {
      status: latest.status,
      reason: latest.reason,
      created_date: formatShortDate(latest.created_at),
      reviewed_date: formatShortDate(latest.reviewed_at),
    };
  } catch (error) {
    console.warn('Admin request lookup failed:', error.message);
    state.available = false;
  }
  return state;
}

app.post('/profile/admin-request', async (req, res) => {
  const wantsJson = !req.accepts('html');
  const finish = (code, status = 200) => (wantsJson
    ? res.status(status).json({ ok: status < 400, code, message: ADMIN_REQUEST_MESSAGES[code].text })
    : res.redirect(`/profile?adminRequest=${code}#admin-access`));

  const sessionUser = req.session && req.session.user;
  if (!sessionUser) {
    return wantsJson
      ? res.status(401).json({ ok: false, message: 'Please sign in to continue.' })
      : res.redirect('/login');
  }

  const reason = String((req.body || {}).reason || '').trim();
  if (reason.length > 500) return finish('reason-too-long', 400);

  try {
    const [[row]] = await query('SELECT role FROM users WHERE id = ?', [sessionUser.id]);
    if (!row) return finish('unavailable', 404);
    sessionUser.role = row.role;
    if (row.role === 'admin') return finish('already-admin', 400);

    await adminRequests.create(sessionUser.id, reason);
    return finish('sent', 201);
  } catch (error) {
    if (error instanceof adminRequests.PendingRequestError) return finish('pending', 409);
    console.error('Admin request error:', error);
    return finish('unavailable', 500);
  }
});

app.get('/profile', async (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }

  const user = req.session.user;
  const adminRequest = await loadAdminRequestState(user);
  adminRequest.flash = ADMIN_REQUEST_MESSAGES[req.query.adminRequest] || null;

  try {
    const [[stats]] = await query(`
      SELECT
        (
          SELECT COUNT(*)
          FROM reports
          WHERE user_id = ?
        ) AS total_reports,
        (
          SELECT COUNT(*)
          FROM report_votes
          WHERE user_id = ? AND vote = 'confirm'
        ) AS confirms,
        (
          SELECT COUNT(*)
          FROM report_votes
          WHERE user_id = ? AND vote = 'dispute'
        ) AS disputes
    `, [user.id, user.id, user.id]);

    const [reports] = await query(`
      SELECT
        r.name AS resource_name,
        r.building,
        co.label AS condition_name,
        rp.comment,
        rp.is_hidden,
        DATE_FORMAT(rp.created_at, '%d %b %Y') AS report_date
      FROM reports rp
      JOIN resources r ON r.id = rp.resource_id
      JOIN condition_options co ON co.id = rp.condition_id
      WHERE rp.user_id = ?
      ORDER BY rp.created_at DESC, rp.id DESC
      LIMIT 10
    `, [user.id]);

    const [votes] = await query(`
      SELECT
        r.name AS resource_name,
        r.building,
        co.label AS condition_name,
        rv.vote
      FROM report_votes rv
      JOIN reports rp ON rp.id = rv.report_id
      JOIN resources r ON r.id = rp.resource_id
      JOIN condition_options co ON co.id = rp.condition_id
      WHERE rv.user_id = ?
        AND rp.is_hidden = FALSE
      ORDER BY rv.created_at DESC
      LIMIT 10
    `, [user.id]);

    res.render('profile', {
      title: 'My profile',
      user,
      adminRequest,
      stats,
      reports,
      votes,
      activityError: false,
    });

  } catch (error) {
    console.error('Profile error:', error);

    res.render('profile', {
      title: 'My profile',
      user,
      adminRequest,
      stats: null,
      reports: [],
      votes: [],
      activityError: true,
    });
  }
});

// ---------------------------------------------------------------------------
// Admin
// Every admin is a user (same `users` table); only rows with role = 'admin'
// get through. The role is re-read from the database on each request so that
// a demoted admin loses access immediately rather than at their next login.
// ---------------------------------------------------------------------------

function requireAdmin({ api }) {
  return async (req, res, next) => {
    const sessionUser = req.session && req.session.user;
    if (!sessionUser) {
      return api
        ? res.status(401).json({ ok: false, message: 'Please sign in to continue.' })
        : res.redirect('/login');
    }

    try {
      const [[row]] = await query('SELECT role FROM users WHERE id = ?', [sessionUser.id]);
      if (!row) {
        req.session.destroy(() => {});
        return api
          ? res.status(401).json({ ok: false, message: 'Please sign in to continue.' })
          : res.redirect('/login');
      }

      sessionUser.role = row.role;
      if (row.role !== 'admin') {
        return api
          ? res.status(403).json({ ok: false, message: 'Admins only.' })
          : res.redirect('/dashboard');
      }

      next();
    } catch (error) {
      console.error('Admin check error:', error);
      return api
        ? res.status(500).json({ ok: false, message: 'Could not verify admin access.' })
        : res.status(500).send('Could not verify admin access.');
    }
  };
}

const requireAdminPage = requireAdmin({ api: false });
const requireAdminApi = requireAdmin({ api: true });

app.get('/admin', requireAdminPage, (req, res) => {
  res.render('admin', { title: 'Admin', user: req.session.user });
});

app.get('/api/admin/overview', requireAdminApi, async (req, res) => {
  try {
    const [[stats]] = await query(`
      SELECT
        (SELECT COUNT(*) FROM users) AS total_users,
        (SELECT COUNT(*) FROM users WHERE role = 'admin') AS total_admins,
        (SELECT COUNT(*) FROM reports) AS total_reports,
        (SELECT COUNT(*) FROM reports WHERE is_hidden = TRUE) AS hidden_reports,
        (SELECT COUNT(*) FROM resources) AS total_resources,
        (SELECT COUNT(*) FROM resources WHERE is_active = FALSE) AS inactive_resources
    `);

    const [users] = await query(`
      SELECT u.id, u.name, u.email, u.role, u.created_at,
             (SELECT COUNT(*) FROM reports rp WHERE rp.user_id = u.id) AS report_count
      FROM users u
      ORDER BY u.role = 'admin' DESC, u.created_at DESC
    `);

    const [reports] = await query(`
      SELECT rp.id, rp.comment, rp.created_at, rp.is_hidden, rp.moderated_at,
             r.name AS resource_name, r.building,
             co.label AS condition_name,
             u.name AS reporter_name,
             m.name AS moderator_name,
             SUM(CASE WHEN rv.vote = 'confirm' THEN 1 ELSE 0 END) AS confirm_count,
             SUM(CASE WHEN rv.vote = 'dispute' THEN 1 ELSE 0 END) AS dispute_count
      FROM reports rp
      JOIN resources r ON r.id = rp.resource_id
      JOIN condition_options co ON co.id = rp.condition_id
      JOIN users u ON u.id = rp.user_id
      LEFT JOIN users m ON m.id = rp.moderated_by
      LEFT JOIN report_votes rv ON rv.report_id = rp.id
      GROUP BY rp.id, rp.comment, rp.created_at, rp.is_hidden, rp.moderated_at,
               r.name, r.building, co.label, u.name, m.name
      ORDER BY rp.created_at DESC
      LIMIT 100
    `);

    const [resources] = await query(`
      SELECT r.id, r.name, r.category_id, r.building, r.floor, r.description,
             r.capacity, r.features, r.is_active, c.name AS category_name,
             (SELECT COUNT(*) FROM reports rp WHERE rp.resource_id = r.id) AS report_count
      FROM resources r
      JOIN categories c ON c.id = r.category_id
      ORDER BY r.name ASC
    `);

    const [categories] = await query('SELECT id, name FROM categories ORDER BY name ASC');

    // Kept separate so the rest of the page still loads if request storage fails.
    let pendingRequests = [];
    let adminRequestsAvailable = true;
    try {
      pendingRequests = await adminRequests.listPending();
    } catch (error) {
      console.warn('Admin requests unavailable:', error.message);
      adminRequestsAvailable = false;
    }
    stats.pending_requests = pendingRequests.length;

    res.json({
      ok: true,
      currentUserId: req.session.user.id,
      stats: Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, Number(value || 0)])),
      users: users.map((u) => ({ ...u, report_count: Number(u.report_count || 0) })),
      reports: reports.map((rp) => ({
        ...rp,
        is_hidden: Boolean(rp.is_hidden),
        confirm_count: Number(rp.confirm_count || 0),
        dispute_count: Number(rp.dispute_count || 0),
      })),
      resources: resources.map((r) => ({
        ...r,
        is_active: Boolean(r.is_active),
        report_count: Number(r.report_count || 0),
      })),
      categories,
      adminRequests: pendingRequests,
      adminRequestsAvailable,
    });
  } catch (error) {
    console.error('Admin overview error:', error);
    res.status(500).json({ ok: false, message: 'Could not load admin data.' });
  }
});

app.patch('/api/admin/admin-requests/:requestId', requireAdminApi, async (req, res) => {
  const requestId = Number(req.params.requestId);
  const decision = String((req.body || {}).decision || '');

  if (!Number.isInteger(requestId) || requestId <= 0 || !['approve', 'deny'].includes(decision)) {
    return res.status(400).json({ ok: false, message: 'Choose a valid request and decision.' });
  }

  try {
    const request = await adminRequests.review(requestId, decision, req.session.user.id);
    if (!request) {
      return res.status(404).json({ ok: false, message: 'That request was not found or has already been reviewed.' });
    }
    res.json({ ok: true, message: decision === 'approve' ? 'Request approved. The user is now an admin.' : 'Request denied.' });
  } catch (error) {
    console.error('Admin request review error:', error);
    res.status(500).json({ ok: false, message: 'Could not review the request.' });
  }
});

app.patch('/api/admin/users/:userId/role', requireAdminApi, async (req, res) => {
  const userId = Number(req.params.userId);
  const role = String((req.body || {}).role || '');

  if (!Number.isInteger(userId) || userId <= 0 || !['user', 'admin'].includes(role)) {
    return res.status(400).json({ ok: false, message: 'Choose a valid user and role.' });
  }

  if (userId === Number(req.session.user.id) && role !== 'admin') {
    return res.status(400).json({ ok: false, message: 'You cannot remove your own admin access.' });
  }

  try {
    const [result] = await query('UPDATE users SET role = ? WHERE id = ?', [role, userId]);
    if (!result.affectedRows) {
      return res.status(404).json({ ok: false, message: 'User not found.' });
    }
    if (role === 'admin') {
      // Promoting directly also closes any request the user had waiting.
      await adminRequests.closePendingForUser(userId, req.session.user.id)
        .catch((error) => console.warn('Could not close pending admin request:', error.message));
    }
    res.json({ ok: true, message: role === 'admin' ? 'User promoted to admin.' : 'Admin access removed.' });
  } catch (error) {
    console.error('Admin role update error:', error);
    res.status(500).json({ ok: false, message: 'Could not update the role.' });
  }
});

app.patch('/api/admin/reports/:reportId/visibility', requireAdminApi, async (req, res) => {
  const reportId = Number(req.params.reportId);
  const hidden = (req.body || {}).hidden;

  if (!Number.isInteger(reportId) || reportId <= 0 || typeof hidden !== 'boolean') {
    return res.status(400).json({ ok: false, message: 'Choose a valid report.' });
  }

  try {
    const [result] = await query(
      'UPDATE reports SET is_hidden = ?, moderated_by = ?, moderated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [hidden, req.session.user.id, reportId]
    );
    if (!result.affectedRows) {
      return res.status(404).json({ ok: false, message: 'Report not found.' });
    }
    res.json({ ok: true, message: hidden ? 'Report hidden.' : 'Report restored.' });
  } catch (error) {
    console.error('Admin report moderation error:', error);
    res.status(500).json({ ok: false, message: 'Could not update the report.' });
  }
});

// Validates and normalises a resource payload. Returns { error } or { values }.
async function parseResourceInput(body = {}) {
  const text = (value) => String(value ?? '').trim();
  const name = text(body.name);
  const building = text(body.building);
  const floor = text(body.floor);
  const description = text(body.description);
  const features = text(body.features);
  const categoryId = Number(body.category_id);
  const rawCapacity = text(body.capacity);
  const capacity = rawCapacity === '' ? null : Number(rawCapacity);

  if (!name || name.length > 120) return { error: 'Name is required (up to 120 characters).' };
  if (!building || building.length > 100) return { error: 'Building is required (up to 100 characters).' };
  if (floor.length > 30) return { error: 'Floor must be 30 characters or fewer.' };
  if (features.length > 255) return { error: 'Features must be 255 characters or fewer.' };
  if (description.length > 5000) return { error: 'Description must be 5000 characters or fewer.' };
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0 || capacity > 65535)) {
    return { error: 'Capacity must be a whole number between 0 and 65535.' };
  }
  if (!Number.isInteger(categoryId) || categoryId <= 0) return { error: 'Choose a category.' };

  const [[category]] = await query('SELECT id FROM categories WHERE id = ?', [categoryId]);
  if (!category) return { error: 'Choose a valid category.' };

  return {
    values: {
      name,
      category_id: categoryId,
      building,
      floor: floor || null,
      description: description || null,
      capacity,
      features: features || null,
    },
  };
}

app.post('/api/admin/resources', requireAdminApi, async (req, res) => {
  try {
    const { error, values } = await parseResourceInput(req.body);
    if (error) return res.status(400).json({ ok: false, message: error });

    const [result] = await query(
      `INSERT INTO resources (name, category_id, building, floor, description, capacity, features)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [values.name, values.category_id, values.building, values.floor,
        values.description, values.capacity, values.features]
    );
    res.status(201).json({ ok: true, id: result.insertId, message: 'Resource added.' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, message: 'A resource with that name already exists.' });
    }
    console.error('Admin resource create error:', error);
    res.status(500).json({ ok: false, message: 'Could not add the resource.' });
  }
});

app.put('/api/admin/resources/:resourceId', requireAdminApi, async (req, res) => {
  const resourceId = Number(req.params.resourceId);
  if (!Number.isInteger(resourceId) || resourceId <= 0) {
    return res.status(400).json({ ok: false, message: 'Choose a valid resource.' });
  }

  try {
    const { error, values } = await parseResourceInput(req.body);
    if (error) return res.status(400).json({ ok: false, message: error });

    const [[existing]] = await query('SELECT category_id FROM resources WHERE id = ?', [resourceId]);
    if (!existing) return res.status(404).json({ ok: false, message: 'Resource not found.' });

    // Reports reference (resource_id, category_id), so the category is locked once reports exist.
    if (Number(existing.category_id) !== values.category_id) {
      const [[{ count }]] = await query('SELECT COUNT(*) AS count FROM reports WHERE resource_id = ?', [resourceId]);
      if (Number(count) > 0) {
        return res.status(409).json({
          ok: false,
          message: 'This resource already has reports, so its category cannot be changed.',
        });
      }
    }

    await query(
      `UPDATE resources
       SET name = ?, category_id = ?, building = ?, floor = ?, description = ?, capacity = ?, features = ?
       WHERE id = ?`,
      [values.name, values.category_id, values.building, values.floor,
        values.description, values.capacity, values.features, resourceId]
    );
    res.json({ ok: true, message: 'Resource updated.' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, message: 'A resource with that name already exists.' });
    }
    console.error('Admin resource update error:', error);
    res.status(500).json({ ok: false, message: 'Could not update the resource.' });
  }
});

app.patch('/api/admin/resources/:resourceId/active', requireAdminApi, async (req, res) => {
  const resourceId = Number(req.params.resourceId);
  const active = (req.body || {}).active;

  if (!Number.isInteger(resourceId) || resourceId <= 0 || typeof active !== 'boolean') {
    return res.status(400).json({ ok: false, message: 'Choose a valid resource.' });
  }

  try {
    const [result] = await query('UPDATE resources SET is_active = ? WHERE id = ?', [active, resourceId]);
    if (!result.affectedRows) {
      return res.status(404).json({ ok: false, message: 'Resource not found.' });
    }
    res.json({ ok: true, message: active ? 'Resource activated.' : 'Resource deactivated.' });
  } catch (error) {
    console.error('Admin resource update error:', error);
    res.status(500).json({ ok: false, message: 'Could not update the resource.' });
  }
});

app.get('/', (req, res) => {
  if (req.session.user) {
    return res.redirect('/resources');
  }
  return res.redirect('/login');
});

app.use('/auth', authRoutes);

app.use((req, res) => {
  res.status(404).json({ ok: false, message: 'Route not found' });
});

app.listen(PORT, async () => {
  const dbReady = await testConnection();
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(dbReady ? 'Database connection: OK' : 'Database connection: unavailable, using demo data');
});
