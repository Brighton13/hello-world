// Content script that runs on every page to protect against phishing
// Actively scans ALL links including those in emails (Gmail, Outlook, etc.)
let warningShown = false;
let previewTimeout = null;
let currentPreview = null;

// Whitelisted domains that should never be blocked (only system/internal domains)
const WHITELISTED_DOMAINS = [
  'localhost',
  '127.0.0.1'
];

// Immediately stop execution on chrome://, about:, edge://, etc.
if (window.location.protocol.startsWith('chrome') || 
    window.location.protocol.startsWith('about') ||
    window.location.protocol.startsWith('edge') ||
    window.location.protocol.startsWith('brave') ||
    window.location.protocol.startsWith('moz-extension') ||
    window.location.hostname === 'newtab' ||
    window.location.href.startsWith('chrome://')) {
  
  console.log('LinkGuard: Skipping internal browser page');
  // Exit early - don't run any extension code
  throw new Error('LinkGuard: Not running on internal browser page');
}

// Check if current domain is whitelisted
function isWhitelistedDomain(url) {
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname.replace('www.', '');
    return WHITELISTED_DOMAINS.some(domain => hostname === domain || hostname.endsWith('.' + domain));
  } catch {
    return false;
  }
}

// Check if URL is an email client internal navigation (UI only, not external links)
function isEmailClientInternalNavigation(url) {
  try {
    // Only skip hash-based navigation within email clients (UI state changes)
    if (url.includes('#')) {
      const urlObj = new URL(url);
      const hostname = urlObj.hostname.toLowerCase();
      // Gmail, Outlook, Yahoo Mail UI navigation
      return (hostname.includes('mail.google.com') || 
              hostname.includes('outlook.live.com') ||
              hostname.includes('outlook.office.com') ||
              hostname.includes('mail.yahoo.com')) &&
              urlObj.hash.length > 1; // Has actual hash content
    }
    return false;
  } catch (error) {
    console.error('LinkGuard: Error checking email client navigation:', error);
    return false;
  }
}

// Check if URL is a mailto: link
function isMailtoLink(url) {
  if (!url) return false;
  return url.toLowerCase().startsWith('mailto:');
}

// Check if URL is safe to process
function isSafeToProcess(url) {
  if (!url) return false;
  
  // Skip mailto: links
  if (isMailtoLink(url)) return false;
  
  // Skip javascript: links
  if (url.toLowerCase().startsWith('javascript:')) return false;
  
  // Skip data: URLs
  if (url.toLowerCase().startsWith('data:')) return false;
  
  // Skip blob: URLs
  if (url.toLowerCase().startsWith('blob:')) return false;
  
  // Skip tel: links
  if (url.toLowerCase().startsWith('tel:')) return false;
  
  // Skip sms: links
  if (url.toLowerCase().startsWith('sms:')) return false;
  
  return true;
}

// Main extension code - only runs on normal web pages
(function() {
  const currentDomain = window.location.hostname;
  console.log('LinkGuard: Active protection enabled on', currentDomain);
  console.log('LinkGuard: Monitoring all links for phishing threats...');
  
  // Check if current page needs warning
  try {
    chrome.storage.local.get(['pendingWarning'], (result) => {
      if (chrome.runtime.lastError) {
        console.error('LinkGuard: Storage error:', chrome.runtime.lastError);
        return;
      }
      
      if (result.pendingWarning && !warningShown) {
        // Check if this warning is for the current tab
        chrome.tabs.query({active: true, currentWindow: true}, (tabs) => {
          if (chrome.runtime.lastError) {
            console.error('LinkGuard: Tab query error:', chrome.runtime.lastError);
            return;
          }
          
          if (tabs[0] && tabs[0].id === result.pendingWarning.tabId) {
            // Don't show warning for whitelisted domains
            if (!isWhitelistedDomain(result.pendingWarning.url)) {
              // Clear the warning after 5 seconds to prevent showing it again
              setTimeout(() => {
                chrome.storage.local.remove('pendingWarning');
              }, 5000);
              
              showWarningOverlay(result.pendingWarning.result);
              warningShown = true;
            } else {
              // Auto-clear whitelisted domain warnings
              chrome.storage.local.remove('pendingWarning');
            }
          }
        });
      }
    });
  } catch (error) {
    console.error('LinkGuard: Error checking pending warning:', error);
  }

  // Monitor all links on the page
  document.addEventListener('mouseover', (e) => {
    try {
      const link = e.target.closest('a');
      if (link && link.href && isSafeToProcess(link.href)) {
        // Skip preview for whitelisted domains
        if (isWhitelistedDomain(link.href)) {
          return;
        }
        
        // Skip email client internal UI navigation (hash-based)
        if (isEmailClientInternalNavigation(link.href)) {
          return;
        }
        
        // Clear previous timeout
        if (previewTimeout) {
          clearTimeout(previewTimeout);
        }
        
        // Store link and event for preview
        previewTimeout = setTimeout(() => {
          showLinkPreview(link, e);
        }, 300);
      }
    } catch (error) {
      console.error('LinkGuard: Mouseover handler error:', error);
    }
  });

  // Hide preview when mouse leaves
  document.addEventListener('mouseout', (e) => {
    const link = e.target.closest('a');
    if (link) {
      if (previewTimeout) {
        clearTimeout(previewTimeout);
      }
      hideLinkPreview();
    }
  });

  // Hide preview when scrolling
  window.addEventListener('scroll', () => {
    hideLinkPreview();
  });

  // Intercept click events on links
  document.addEventListener('click', (e) => {
    try {
      const link = e.target.closest('a');
      if (link && link.href) {
        
        // Don't process unsafe URLs (mailto:, tel:, javascript:, etc.)
        if (!isSafeToProcess(link.href)) {
          return; // Let browser handle normally
        }
        
        // Skip whitelisted domains entirely
        if (isWhitelistedDomain(link.href)) {
          return; // Let browser handle normally
        }
        
        // Skip email client internal UI navigation (hash-based)
        if (isEmailClientInternalNavigation(link.href)) {
          return; // Let browser handle normally
        }
        
        // Skip if modifier keys are pressed (user wants new tab/window)
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          return; // Let browser handle normally
        }
        
        // Skip if it's a same-page anchor link
        if (link.href.includes('#') && link.href.split('#')[0] === window.location.href.split('#')[0]) {
          return; // Let browser handle normally
        }
        
        e.preventDefault();
        handleLinkClick(link.href, e);
      }
    } catch (error) {
      console.error('LinkGuard: Click handler error:', error);
      // Let the link work normally if our handler fails
    }
  }, true);

  // Also handle middle clicks
  document.addEventListener('auxclick', (e) => {
    try {
      if (e.button === 1) { // Middle click
        const link = e.target.closest('a');
        if (link && link.href && isSafeToProcess(link.href)) {
          
          // Skip whitelisted domains
          if (isWhitelistedDomain(link.href)) {
            return;
          }
          
          // Skip email client internal UI navigation (hash-based)
          if (isEmailClientInternalNavigation(link.href)) {
            return;
          }
          
          e.preventDefault();
          // For middle clicks, we'll just verify but not block
          verifyAndOpenInNewTab(link.href);
        }
      }
    } catch (error) {
      console.error('LinkGuard: Auxclick handler error:', error);
    }
  });

  // Show warning overlay
  function showWarningOverlay(result) {
    // Remove any existing overlay
    const existingOverlay = document.querySelector('.linkguard-warning-overlay');
    if (existingOverlay) {
      existingOverlay.remove();
    }

    const overlay = document.createElement('div');
    overlay.className = 'linkguard-warning-overlay';
    overlay.innerHTML = `
      <div class="linkguard-warning-modal">
        <div class="linkguard-warning-header">
          <h2>⚠️ Security Warning</h2>
          <button class="linkguard-close-btn" id="linkguard-close-overlay">×</button>
        </div>
        <div class="linkguard-warning-body">
          <p><strong>This website appears suspicious!</strong></p>
          <div class="linkguard-warning-details">
            <p>${result.message || 'Unknown threat detected'}</p>
            <p>Trust Score: <span class="linkguard-score-${getScoreClass(result.score)}">${result.score || 0}/100</span></p>
            ${result.owner ? `<p>Impersonating: <strong>${result.owner}</strong></p>` : ''}
            ${result.risk_factors ? `
              <div class="linkguard-risk-factors">
                <p>Risk factors detected:</p>
                <ul>
                  ${result.risk_factors.map(factor => `<li>${factor}</li>`).join('')}
                </ul>
              </div>
            ` : ''}
          </div>
          <div class="linkguard-warning-actions">
            <button id="linkguard-go-back" class="linkguard-btn-safe">Go Back (Recommended)</button>
            <button id="linkguard-proceed" class="linkguard-btn-danger">Proceed Anyway</button>
          </div>
          <p class="linkguard-warning-note">Only proceed if you're absolutely sure this site is safe.</p>
        </div>
      </div>
    `;
    
    document.body.appendChild(overlay);
    
    // Add event listeners after elements are in DOM
    setTimeout(() => {
      const proceedBtn = document.getElementById('linkguard-proceed');
      const goBackBtn = document.getElementById('linkguard-go-back');
      const closeBtn = document.getElementById('linkguard-close-overlay');
      
      if (proceedBtn) {
        proceedBtn.addEventListener('click', () => {
          overlay.remove();
          chrome.storage.local.remove('pendingWarning');
          // Allow navigation to proceed
          window.location.href = result.url || window.location.href;
        });
      }
      
      if (goBackBtn) {
        goBackBtn.addEventListener('click', () => {
          overlay.remove();
          chrome.storage.local.remove('pendingWarning');
          window.history.back();
        });
      }
      
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          overlay.remove();
        });
      }
    }, 100);
  }

  // Hide link preview
  function hideLinkPreview() {
    const preview = document.getElementById('linkguard-preview');
    if (preview) {
      preview.style.display = 'none';
      preview.classList.remove('visible');
    }
    currentPreview = null;
  }

  // Show link preview on hover
  async function showLinkPreview(linkElement, event) {
    try {
      const url = linkElement.href;
      
      // Validate URL
      try {
        new URL(url);
      } catch {
        return; // Invalid URL, skip preview
      }
      
      // Don't show preview for same-page links
      if (url.startsWith('#')) {
        return;
      }
      
      // Don't show preview for non-web URLs
      if (!isSafeToProcess(url)) {
        return;
      }
      
      // Skip preview for whitelisted domains (already checked in event listener)
      
      // Create or update preview element
      let preview = document.getElementById('linkguard-preview');
      if (!preview) {
        preview = document.createElement('div');
        preview.id = 'linkguard-preview';
        preview.className = 'linkguard-preview';
        document.body.appendChild(preview);
      }
      
      // Show loading state
      preview.innerHTML = '<div class="linkguard-preview-loading">🔍 Analyzing link...</div>';
      preview.style.display = 'block';
      preview.classList.add('visible');
      
      // Position preview near cursor
      positionPreview(preview, event);
      
      // Store current preview URL to avoid stale updates
      currentPreview = url;
      
      // Get verification result with timeout (reduced for speed)
      const response = await Promise.race([
        new Promise(resolve => {
          try {
            chrome.runtime.sendMessage(
              { action: 'verifyLink', url: url, context: 'hover' },
              (result) => {
                if (chrome.runtime.lastError) {
                  console.error('LinkGuard: Preview message error:', chrome.runtime.lastError);
                  resolve(null);
                } else {
                  resolve(result);
                }
              }
            );
          } catch (err) {
            console.error('LinkGuard: Preview send error:', err);
            resolve(null);
          }
        }),
        new Promise(resolve => setTimeout(() => resolve(null), 2000)) // Reduced to 2 seconds
      ]);
      
      // Only update if this is still the current preview
      if (currentPreview !== url) {
        return;
      }
      
      if (response) {
        try {
          const hostname = new URL(url).hostname;
          const score = response.score || 0;
          const scoreClass = getScoreClass(score);
          
          preview.innerHTML = `
            <div class="linkguard-preview-content">
              <div class="linkguard-preview-header">
                <span class="linkguard-preview-domain">${hostname}</span>
                ${response.owner ? `<span class="linkguard-preview-owner">Claims to be: ${response.owner}</span>` : ''}
              </div>
              <div class="linkguard-preview-score linkguard-score-${scoreClass}">
                <div class="linkguard-score-bar">
                  <div class="linkguard-score-fill" style="width: ${score}%"></div>
                </div>
                <span class="linkguard-score-value">${score}% Trust Score</span>
              </div>
              <div class="linkguard-preview-message">${response.message || 'No additional information'}</div>
              ${response.risk_factors && response.risk_factors.length > 0 ? `
                <div class="linkguard-preview-risks">
                  <div class="linkguard-risks-title">⚠️ Risk factors:</div>
                  <ul class="linkguard-risks-list">
                    ${response.risk_factors.slice(0, 3).map(factor => `<li>${factor}</li>`).join('')}
                    ${response.risk_factors.length > 3 ? `<li>+${response.risk_factors.length - 3} more</li>` : ''}
                  </ul>
                </div>
              ` : ''}
            </div>
          `;
        } catch (e) {
          preview.innerHTML = '<div class="linkguard-preview-error">❌ Invalid URL format</div>';
        }
      } else {
        preview.innerHTML = '<div class="linkguard-preview-error">⚡ Quick check unavailable - proceed with caution</div>';
      }
    } catch (error) {
      console.error('Preview error:', error);
      hideLinkPreview();
    }
  }

  // Position preview near cursor but keep it in viewport
  function positionPreview(preview, event) {
    const x = event.clientX;
    const y = event.clientY;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    
    preview.style.display = 'block';
    
    // Get preview dimensions after display block
    const previewWidth = preview.offsetWidth;
    const previewHeight = preview.offsetHeight;
    
    let left = x + 15;
    let top = y + 15;
    
    // Adjust if preview would go off screen
    if (left + previewWidth > viewportWidth) {
      left = x - previewWidth - 15;
    }
    
    if (top + previewHeight > viewportHeight) {
      top = y - previewHeight - 15;
    }
    
    // Ensure preview stays within viewport bounds
    left = Math.max(5, Math.min(left, viewportWidth - previewWidth - 5));
    top = Math.max(5, Math.min(top, viewportHeight - previewHeight - 5));
    
    preview.style.left = left + 'px';
    preview.style.top = top + 'px';
  }

  function getScoreClass(score) {
    if (!score) return 'unknown';
    if (score >= 80) return 'high';
    if (score >= 50) return 'medium';
    return 'low';
  }

  // Handle link clicks
  async function handleLinkClick(url, event) {
    try {
      // Validate URL
      const urlObj = new URL(url);
      console.log('LinkGuard: Verifying link ->', urlObj.hostname);
      
      // Show loading indicator
      showLoadingIndicator();
      
      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          resolve(null); // Timeout after 5 seconds for faster response
        }, 5000);
        
        try {
          chrome.runtime.sendMessage(
            { action: 'verifyLink', url: url, context: 'click' },
            (response) => {
              clearTimeout(timeout);
              if (chrome.runtime.lastError) {
                console.error('LinkGuard: Message error:', chrome.runtime.lastError);
                resolve(null);
              } else {
                resolve(response);
              }
            }
          );
        } catch (err) {
          clearTimeout(timeout);
          console.error('LinkGuard: Send message error:', err);
          resolve(null);
        }
      });
      
      hideLoadingIndicator();
      
      if (result && result.safe === false && result.score < 60) {
        console.warn('LinkGuard: ⚠️ SUSPICIOUS LINK DETECTED -', url, '- Trust Score:', result.score);
        // Show custom confirmation dialog instead of browser confirm
        showConfirmationDialog(url, result);
      } else {
        if (result) {
          if (result.source === 'local_db') {
            console.log('LinkGuard: ⚡ Instant verification from local database - Trust Score:', result.score);
          } else {
            console.log('LinkGuard: ✓ Link verified - Trust Score:', result.score);
          }
        }
        // Safe or unknown link - proceed normally
        window.location.href = url;
      }
    } catch (error) {
      console.error('LinkGuard: Link click error:', error);
      hideLoadingIndicator();
      
      // If verification fails, show brief warning but still allow navigation
      console.log('LinkGuard: Verification unavailable - allowing navigation');
      window.location.href = url;
    }
  }

  // Show confirmation dialog
  function showConfirmationDialog(url, result) {
    const overlay = document.createElement('div');
    overlay.className = 'linkguard-warning-overlay';
    overlay.innerHTML = `
      <div class="linkguard-warning-modal linkguard-confirm-modal">
        <div class="linkguard-warning-header">
          <h2>⚠️ Suspicious Link Detected</h2>
        </div>
        <div class="linkguard-warning-body">
          <p><strong>Are you sure you want to visit this link?</strong></p>
          <p class="linkguard-warning-url">${url}</p>
          <div class="linkguard-warning-details">
            <p>${result.message || 'This link appears suspicious'}</p>
            <p>Trust Score: <span class="linkguard-score-${getScoreClass(result.score)}">${result.score || 0}%</span></p>
          </div>
          <div class="linkguard-warning-actions">
            <button id="linkguard-cancel" class="linkguard-btn-safe">Cancel</button>
            <button id="linkguard-continue" class="linkguard-btn-danger">Continue Anyway</button>
          </div>
        </div>
      </div>
    `;
    
    document.body.appendChild(overlay);
    
    document.getElementById('linkguard-cancel').addEventListener('click', () => {
      overlay.remove();
    });
    
    document.getElementById('linkguard-continue').addEventListener('click', () => {
      overlay.remove();
      window.location.href = url;
    });
  }

  // Verify and open in new tab for middle clicks
  async function verifyAndOpenInNewTab(url) {
    try {
      const result = await new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(null), 3000); // Faster for new tabs
        
        try {
          chrome.runtime.sendMessage(
            { action: 'verifyLink', url: url, context: 'newtab' },
            (response) => {
              clearTimeout(timeout);
              if (chrome.runtime.lastError) {
                console.error('LinkGuard: Message error:', chrome.runtime.lastError);
                resolve(null);
              } else {
                resolve(response);
              }
            }
          );
        } catch (err) {
          clearTimeout(timeout);
          console.error('LinkGuard: Send message error:', err);
          resolve(null);
        }
      });
      
      if (result && result.safe === false && result.score < 60) {
        if (confirm(`⚠️ Warning: This link appears suspicious!\n\nURL: ${url}\n\nOpen anyway?`)) {
          window.open(url, '_blank');
        }
      } else {
        window.open(url, '_blank');
      }
    } catch (error) {
      console.error('LinkGuard: Verify new tab error:', error);
      window.open(url, '_blank');
    }
  }

  // Loading indicator
  function showLoadingIndicator() {
    let loader = document.getElementById('linkguard-loader');
    if (!loader) {
      loader = document.createElement('div');
      loader.id = 'linkguard-loader';
      loader.className = 'linkguard-loader';
      loader.innerHTML = '<div class="linkguard-loader-spinner"></div><span>Verifying link...</span>';
      document.body.appendChild(loader);
    }
    loader.style.display = 'flex';
  }

  function hideLoadingIndicator() {
    const loader = document.getElementById('linkguard-loader');
    if (loader) {
      loader.style.display = 'none';
    }
  }
})();