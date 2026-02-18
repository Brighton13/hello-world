document.addEventListener('DOMContentLoaded', async () => {
  try {
    // Get current tab info
    let tab;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs[0];
    } catch (tabError) {
      console.error('LinkGuard: Failed to query tabs:', tabError);
      document.getElementById('currentSite').textContent = 'Unable to access tab';
      return;
    }
    
    if (tab && tab.url) {
      try {
        // Handle different URL types
        if (tab.url.startsWith('chrome://') || tab.url.startsWith('about:') || 
            tab.url.startsWith('edge://') || tab.url.startsWith('brave://')) {
          document.getElementById('currentSite').textContent = 'Internal browser page';
          document.getElementById('trustScore').textContent = 'N/A';
          return;
        }
        
        if (tab.url.startsWith('mailto:')) {
          document.getElementById('currentSite').textContent = 'Email link';
          document.getElementById('trustScore').textContent = '100%';
          document.getElementById('trustScoreFill').style.width = '100%';
          document.getElementById('trustScoreFill').style.background = '#28a745';
          return;
        }
        
        const hostname = new URL(tab.url).hostname;
        document.getElementById('currentSite').textContent = hostname;
        
        // Get verification result with timeout
        const timeoutPromise = new Promise((resolve) => {
          setTimeout(() => resolve(null), 5000);
        });
        
        const messagePromise = new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage(
              { action: 'verifyLink', url: tab.url },
              (result) => {
                if (chrome.runtime.lastError) {
                  console.error('LinkGuard: Message error:', chrome.runtime.lastError);
                  resolve(null);
                } else {
                  resolve(result);
                }
              }
            );
          } catch (err) {
            console.error('LinkGuard: Send message error:', err);
            resolve(null);
          }
        });
        
        const result = await Promise.race([messagePromise, timeoutPromise]);
        
        if (result) {
          const score = result.score || 50;
          document.getElementById('trustScore').textContent = score + '%';
          document.getElementById('trustScoreFill').style.width = score + '%';
          
          // Change color based on score
          const fill = document.getElementById('trustScoreFill');
          if (score >= 80) {
            fill.style.background = '#28a745';
          } else if (score >= 50) {
            fill.style.background = '#ffc107';
          } else {
            fill.style.background = '#dc3545';
          }
        } else {
          document.getElementById('trustScore').textContent = 'Timeout';
        }
      } catch (urlError) {
        console.error('LinkGuard: URL processing error:', urlError);
        document.getElementById('currentSite').textContent = 'Invalid URL';
      }
    }
    
    // Check OpenRouter API status
    try {
      const indicator = document.getElementById('apiIndicator');
      const statusText = document.getElementById('apiStatusText');
      
      // Only check API status if elements exist in the DOM
      if (indicator && statusText) {
        chrome.runtime.sendMessage({ action: 'checkApiKey' }, (response) => {
          if (chrome.runtime.lastError) {
            console.error('LinkGuard: API check error:', chrome.runtime.lastError);
            return;
          }
          
          if (response && response.hasKey) {
            indicator.className = 'status-indicator status-active';
            statusText.textContent = 'OpenRouter: Connected';
          } else {
            indicator.className = 'status-indicator status-inactive';
            statusText.textContent = 'OpenRouter: API Key Missing';
          }
        });
      }
    } catch (apiError) {
      console.error('LinkGuard: API status check error:', apiError);
    }
    
    // Load stats
    try {
      chrome.storage.local.get(['linksScanned', 'threatsBlocked', 'trustedSites', 'totalTokens', 'apiCalls'], (data) => {
        if (chrome.runtime.lastError) {
          console.error('LinkGuard: Stats load error:', chrome.runtime.lastError);
          return;
        }
        
        try {
          document.getElementById('linksScanned').textContent = data.linksScanned || 0;
          document.getElementById('threatsBlocked').textContent = data.threatsBlocked || 0;
          document.getElementById('trustedSites').textContent = data.trustedSites || 0;
        } catch (domError) {
          console.error('LinkGuard: DOM update error:', domError);
        }
      });
      
      // Load database stats
      chrome.runtime.sendMessage({ action: 'getDatabaseStats' }, (stats) => {
        if (chrome.runtime.lastError) {
          console.error('LinkGuard: Database stats error:', chrome.runtime.lastError);
          return;
        }
        
        if (stats && stats.totalDomains) {
          console.log('LinkGuard: Local database has', stats.totalDomains, 'verified domains');
          console.log('  - Built-in:', stats.builtinDomains);
          console.log('  - Learned:', stats.learnedDomains);
        }
      });
    } catch (statsError) {
      console.error('LinkGuard: Stats error:', statsError);
    }
  } catch (error) {
    console.error('LinkGuard: Popup initialization error:', error);
  }
});