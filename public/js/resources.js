const qInput = document.querySelector('#q');
const categorySelect = document.querySelector('#category');
const listEl = document.querySelector('#list');
const messageEl = document.querySelector('#message');
const countEl = document.querySelector('#count');

let allResources = [];
let selectedBuilding = '';

function setMessage(text, tone = 'info') {
  messageEl.textContent = text;
  messageEl.style.color = tone === 'error' ? '#b91c1c' : '#1f2937';
}

function renderCategoryOptions(categories) {
  const options = ['<option value="">All categories</option>'];
  categories.forEach((category) => {
    options.push(`<option value="${category.name}">${category.name}</option>`);
  });
  categorySelect.innerHTML = options.join('');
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
  const filtered = getFilteredResources();
  countEl.textContent = `${filtered.length} result${filtered.length === 1 ? '' : 's'}`;

  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty">No resources match your filter.</div>';
    return;
  }

  listEl.innerHTML = filtered.map((resource) => `
    <article class="resource-card">
      <span class="badge">${resource.category_name || 'Resource'}</span>
      <h2>
        <a href="/resources/${Number(resource.id)}">
          ${resource.name}
        </a>
      </h2>
      <p class="meta"><strong>Building:</strong> ${resource.building || 'N/A'}</p>
      <p class="meta"><strong>Floor:</strong> ${resource.floor || 'N/A'}</p>
      <p class="meta"><strong>Capacity:</strong> ${resource.capacity || 'N/A'}</p>
      <p class="meta"><strong>Features:</strong> ${resource.features || 'N/A'}</p>
      <p>${resource.description || 'No description available.'}</p>
      <p class="meta"><strong>Latest status:</strong> ${resource.latest_condition || 'Unknown'}</p>
      <p class="meta"><strong>Recent comment:</strong> ${resource.latest_comment || 'No recent report'}</p>
    </article>
  `).join('');
}

async function loadResources() {
  try {
    const resourceResponse = await fetch('/api/resources');
    const categoryResponse = await fetch('/api/categories');

    const resourceData = await resourceResponse.json();
    const categoryData = await categoryResponse.json();

    if (!resourceData.ok || !Array.isArray(resourceData.resources)) {
      throw new Error('Failed to load resources');
    }

    allResources = resourceData.resources;
    renderCategoryOptions(categoryData.categories || []);
    renderResources();
    setMessage('');
  } catch (error) {
    console.error(error);
    setMessage('Could not load resources. Please try again later.', 'error');
    listEl.innerHTML = '<div class="empty">Unable to load campus resources right now.</div>';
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

    if (!response.ok || !data.ok) {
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
