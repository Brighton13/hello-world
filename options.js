// Save settings to storage
document.getElementById('saveBtn').addEventListener('click', saveOptions);

// Load saved settings when page opens
document.addEventListener('DOMContentLoaded', loadOptions);

function saveOptions() {
  try {
    // Validate inputs
    const confidenceValue = parseInt(document.getElementById('confidenceThreshold').value);
    if (isNaN(confidenceValue) || confidenceValue < 0 || confidenceValue > 100) {
      showStatus('Invalid confidence threshold. Must be between 0 and 100.', 'error');
      return;
    }
    
    const cacheDurationValue = parseInt(document.getElementById('cacheDuration').value);
    if (isNaN(cacheDurationValue) || cacheDurationValue < 0) {
      showStatus('Invalid cache duration. Must be a positive number.', 'error');
      return;
    }
    
    const settings = {
      aiProvider: document.getElementById('aiProvider').value,
      openRouterApiKey: document.getElementById('openRouterApiKey').value.trim(),
      aiModel: document.getElementById('aiModel').value,
      apiKey: document.getElementById('apiKey').value.trim(),
      apiEndpoint: document.getElementById('apiEndpoint').value.trim(),
      confidenceThreshold: confidenceValue,
      showPreviews: document.getElementById('showPreviews').checked,
      blockSites: document.getElementById('blockSites').checked,
      showNotifications: document.getElementById('showNotifications').checked,
      warningLevel: document.getElementById('warningLevel').value,
      whitelist: document.getElementById('whitelist').value.split('\n').filter(d => d.trim()).map(d => d.trim()),
      blacklist: document.getElementById('blacklist').value.split('\n').filter(d => d.trim()).map(d => d.trim()),
      anonymousData: document.getElementById('anonymousData').checked,
      cacheResults: document.getElementById('cacheResults').checked,
      cacheDuration: cacheDurationValue
    };
  
    chrome.storage.sync.set(settings, function() {
      if (chrome.runtime.lastError) {
        console.error('LinkGuard: Settings save error:', chrome.runtime.lastError);
        showStatus('Failed to save settings: ' + chrome.runtime.lastError.message, 'error');
        return;
      }
      
      // Notify background script of API key change
      try {
        chrome.runtime.sendMessage({ action: 'settingsUpdated', settings: settings }, (response) => {
          if (chrome.runtime.lastError) {
            console.error('LinkGuard: Settings notification error:', chrome.runtime.lastError);
          }
        });
      } catch (msgError) {
        console.error('LinkGuard: Failed to notify background:', msgError);
      }
      
      showStatus('Settings saved successfully!', 'success');
      
      setTimeout(() => {
        const status = document.getElementById('status');
        if (status) {
          status.style.display = 'none';
        }
      }, 3000);
    });
  } catch (error) {
    console.error('LinkGuard: Save options error:', error);
    showStatus('Failed to save settings: ' + error.message, 'error');
  }
}

function showStatus(message, type) {
  const status = document.getElementById('status');
  if (status) {
    status.textContent = message;
    status.className = 'status ' + type;
    status.style.display = 'block';
  }
}

function loadOptions() {
  try {
    chrome.storage.sync.get({
      // Default values
      aiProvider: 'openrouter',
      openRouterApiKey: '',
      aiModel: 'arcee-ai/trinity-large-preview:free',
      apiKey: '',
      apiEndpoint: '',
      confidenceThreshold: 70,
      showPreviews: true,
      blockSites: true,
      showNotifications: true,
      warningLevel: 'balanced',
      whitelist: [],
      blacklist: [],
      anonymousData: true,
      cacheResults: true,
      cacheDuration: 24
    }, function(items) {
      if (chrome.runtime.lastError) {
        console.error('LinkGuard: Settings load error:', chrome.runtime.lastError);
        showStatus('Failed to load settings: ' + chrome.runtime.lastError.message, 'error');
        return;
      }
      
      try {
        document.getElementById('aiProvider').value = items.aiProvider || 'openrouter';
        document.getElementById('openRouterApiKey').value = items.openRouterApiKey || '';
        document.getElementById('aiModel').value = items.aiModel || 'arcee-ai/trinity-large-preview:free';
        document.getElementById('apiKey').value = items.apiKey || '';
        document.getElementById('apiEndpoint').value = items.apiEndpoint || '';
        document.getElementById('confidenceThreshold').value = items.confidenceThreshold || 70;
        document.getElementById('showPreviews').checked = items.showPreviews !== false;
        document.getElementById('blockSites').checked = items.blockSites !== false;
        document.getElementById('showNotifications').checked = items.showNotifications !== false;
        document.getElementById('warningLevel').value = items.warningLevel || 'balanced';
        document.getElementById('whitelist').value = (items.whitelist || []).join('\n');
        document.getElementById('blacklist').value = (items.blacklist || []).join('\n');
        document.getElementById('anonymousData').checked = items.anonymousData !== false;
        document.getElementById('cacheResults').checked = items.cacheResults !== false;
        document.getElementById('cacheDuration').value = items.cacheDuration || 24;
      } catch (domError) {
        console.error('LinkGuard: DOM update error:', domError);
        showStatus('Failed to update form: ' + domError.message, 'error');
      }
    });
  } catch (error) {
    console.error('LinkGuard: Load options error:', error);
    showStatus('Failed to load settings: ' + error.message, 'error');
  }
}