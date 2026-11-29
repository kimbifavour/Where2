const reportForm = document.getElementById('resourceReportForm');
const conditionSelect = document.getElementById('condition');
const commentInput = document.getElementById('comment');
const submitButton = document.getElementById('submitReport');
const reportMessage = document.getElementById('reportMessage');

async function refreshResourceDetails() {
  const response = await fetch(window.location.pathname);

  if (!response.ok) {
    throw new Error('Could not refresh resource information.');
  }

  const html = await response.text();

  const updatedPage = new DOMParser().parseFromString(
    html,
    'text/html'
  );

  const updatedStatus = updatedPage.getElementById('currentStatus');
  const updatedReports = updatedPage.getElementById('recentReports');

  if (!updatedStatus || !updatedReports) {
    throw new Error('Please refresh the page.');
  }

  document.getElementById('currentStatus')
    .replaceWith(updatedStatus);

  document.getElementById('recentReports')
    .replaceWith(updatedReports);
}

async function submitReport(event) {
  event.preventDefault();

  submitButton.disabled = true;
  conditionSelect.disabled = true;
  commentInput.disabled = true;

  reportMessage.textContent = 'Submitting your report...';

  try {
    const response = await fetch('/api/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        resource_id: Number(reportForm.dataset.resourceId),
        condition_id: Number(conditionSelect.value),
        comment: commentInput.value.trim(),
      }),
    });

    const data = await response.json();

    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'Could not submit report.');
    }

    reportForm.reset();

    reportMessage.textContent = 'Your report was submitted successfully.';

    try {
      await refreshResourceDetails();
    } catch (error) {
      reportMessage.textContent =
        'Report saved. Refresh the page to see the updated information.';
    }

  } catch (error) {
    reportMessage.textContent = error.message;

  } finally {
    submitButton.disabled = false;
    conditionSelect.disabled = false;
    commentInput.disabled = false;
  }
}

reportForm.addEventListener('submit', submitReport);