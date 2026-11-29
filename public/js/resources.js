const qInput = document.querySelector('#q');
const categorySelect = document.querySelector('#category');
const listEl = document.querySelector('#list');
const messageEl = document.querySelector('#message');
const countEl = document.querySelector('#count');

let allResources = [];
let selectedBuilding = '';
let resourcesLoaded = false;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function setMessage(text, tone = 'info') {
  messageEl.textContent = text;
  messageEl.style.color = tone === 'error' ? '#b91c1c' : '#1f2937';
}

function renderCategoryOptions(categories) {
  categorySelect.replaceChildren(
    new Option('All categories', '')
  );

  categories.forEach((category) => {
    categorySelect.add(
      new Option(category.name, category.name)
    );
  });
}

function getFilteredResources() {
  const search = (qInput.value || '').trim().toLowerCase();
  const category = categorySelect.value || '';

  return allResources.filter((resource) => {
    const resourceName = (resource.name || '').toLowerCase();
    const categoryMatch = !category || resource.category_name === category;
    const textMatch = !search || resourceName.includes(search);
    const buildingMatch =
      !selectedBuilding || resource.building === selectedBuilding;
    return categoryMatch && textMatch && buildingMatch;
  });
}

function renderResources() {
  if (!resourcesLoaded) {
    return;
  }

  const filtered = getFilteredResources();

  countEl.textContent =
    `${filtered.length} result${filtered.length === 1 ? '' : 's'}`;

  if (!filtered.length) {
    listEl.innerHTML =
      '<div class="empty">No resources match your filter.</div>';
    return;
  }

  listEl.innerHTML = filtered.map((resource) => `
    <article class="resource-card">

      <span class="badge">
        ${escapeHtml(resource.category_name || 'Resource')}
      </span>

      <h2>
        <a href="/resources/${Number(resource.id)}">
          ${escapeHtml(resource.name)}
        </a>
      </h2>

      <p class="meta">
        <strong>Building:</strong>
        ${escapeHtml(resource.building || 'N/A')}
      </p>

      <p class="meta">
        <strong>Floor:</strong>
        ${escapeHtml(resource.floor || 'N/A')}
      </p>

      <p class="meta">
        <strong>Capacity:</strong>
        ${escapeHtml(resource.capacity ?? 'N/A')}
      </p>

      <p class="meta">
        <strong>Features:</strong>
        ${escapeHtml(resource.features || 'N/A')}
      </p>

      <p>
        ${escapeHtml(resource.description || 'No description available.')}
      </p>

      <p class="meta">
        <strong>Estimated status:</strong>
        ${escapeHtml({
          favorable: 'Favorable',
          moderate: 'Moderate',
          unfavorable: 'Unfavorable',
          unknown: 'Unknown'
        }[resource.status] || 'Unknown')}
      </p>

      <p class="meta">
        <strong>Latest status:</strong>
        ${escapeHtml(resource.latest_condition || 'Unknown')}
      </p>

      <p class="meta">
        <strong>Recent comment:</strong>
        ${escapeHtml(resource.latest_comment || 'No recent report')}
      </p>

    </article>
  `).join('');
}

async function loadResources() {
  resourcesLoaded = false;
  allResources = [];

  setMessage('Loading campus resources...');

  countEl.textContent = '';

  listEl.innerHTML =
    '<div class="empty">Loading campus resources...</div>';

  qInput.disabled = true;
  categorySelect.disabled = true;

  try {
    const [resourceResponse, categoryResponse] =
      await Promise.all([
        fetch('/api/resources'),
        fetch('/api/categories')
      ]);

    const resourceData = await resourceResponse.json();
    const categoryData = await categoryResponse.json();

    if (
      !resourceResponse.ok ||
      !resourceData.ok ||
      !Array.isArray(resourceData.resources)
    ) {
      throw new Error(
        resourceData.message || 'Failed to load resources.'
      );
    }

    if (
      !categoryResponse.ok ||
      !categoryData.ok ||
      !Array.isArray(categoryData.categories)
    ) {
      throw new Error(
        categoryData.message || 'Failed to load categories.'
      );
    }

    allResources = resourceData.resources;

    renderCategoryOptions(categoryData.categories);

    resourcesLoaded = true;

    renderResources();

    setMessage('');

    qInput.disabled = false;
    categorySelect.disabled = false;

  } catch (error) {
    console.error('Resources loading error:', error);

    setMessage(
      'Could not load resources. Please try again later.',
      'error'
    );

    countEl.textContent = '';

    listEl.innerHTML =
      '<div class="empty">Unable to load campus resources right now.</div>';
  }
}

qInput.addEventListener('input', renderResources);
categorySelect.addEventListener('change', renderResources);
const mapHost = document.getElementById('mapHost');
const buildingPanel = document.getElementById('buildingPanel');
const clearBuilding = document.getElementById('clearBuilding');
const mapMessage = document.getElementById('mapMessage');

function statusLabel(status) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function updateMapSelection() {
  const buttons = mapHost.querySelectorAll('.campus-building');

  buttons.forEach(button => {
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.building === selectedBuilding)
    );
  });

  clearBuilding.disabled = !selectedBuilding;
}

function selectBuilding(building) {
  selectedBuilding = building.name;

  const heading = document.createElement('h3');
  heading.textContent = building.name;

  const count = document.createElement('p');
  count.textContent =
    `Active resources: ${building.resourceCount}`;

  const observed = document.createElement('p');
  observed.textContent =
    `Resources with recent reports: ${building.observedResources}`;

  const status = document.createElement('p');
  status.textContent =
    `Estimated status: ${statusLabel(building.status)}`;

  const score = document.createElement('p');
  score.textContent = building.score === null
    ? 'No recent observations available.'
    : `Condition score: ${building.score}/100`;

  buildingPanel.replaceChildren(
    heading,
    count,
    observed,
    status,
    score
  );

  updateMapSelection();
  renderResources();
}

function renderCampusMap(buildings) {
  mapHost.replaceChildren();

  if (buildings.length === 0) {
    mapHost.textContent = 'No campus buildings available.';
    return;
  }

  buildings.forEach(building => {
    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'campus-building';
    button.dataset.building = building.name;
    button.dataset.status = building.status;
    button.setAttribute('aria-pressed', 'false');

    const name = document.createElement('span');
    name.className = 'building-name';
    name.textContent = building.name;

    const count = document.createElement('span');
    count.className = 'building-count';
    count.textContent =
      `${building.resourceCount} resource(s)`;

    const status = document.createElement('span');
    status.className = 'building-status';
    status.textContent = statusLabel(building.status);

    button.append(name, count, status);

    button.addEventListener('click', () => {
      selectBuilding(building);
    });

    mapHost.appendChild(button);
  });

  updateMapSelection();
}

async function loadCampusMap() {
  mapMessage.textContent = 'Loading campus map...';

  try {
    const response = await fetch('/api/campus-map');
    const data = await response.json();

    if (
      !response.ok ||
      !data.ok ||
      !Array.isArray(data.buildings)
    ) {
      throw new Error('Could not load campus map.');
    }

    renderCampusMap(data.buildings);
    mapMessage.textContent = '';

  } catch (error) {
    mapHost.textContent = 'Campus map unavailable.';
    mapMessage.textContent =
      'Could not load buildings. Please try again later.';
  }
}

clearBuilding.addEventListener('click', () => {
  selectedBuilding = '';

  const heading = document.createElement('h3');
  heading.textContent = 'Explore campus';

  const description = document.createElement('p');
  description.textContent =
    'Select a building to view its information.';

  buildingPanel.replaceChildren(heading, description);

  mapHost.querySelector('.campus-building')?.focus();

  updateMapSelection();
  renderResources();
});

loadResources();
loadCampusMap();
