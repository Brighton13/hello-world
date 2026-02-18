// Background service worker for handling API calls and notifications
let legitimateDomainsDB = {};
let openRouterAPIKey = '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';
let apiCallQueue = [];
let isProcessingQueue = false;
let cache = new Map(); // Simple in-memory cache
const CACHE_TTL = 7200000; // 2 hours in milliseconds for better performance
let dbDirty = false; // Track if database needs saving

// Trusted domains that get fast-track verification (very common, legitimate sites)
const TRUSTED_DOMAINS = [
  'google.com', 'youtube.com', 'facebook.com', 'amazon.com', 'apple.com',
  'microsoft.com', 'linkedin.com', 'twitter.com', 'instagram.com',
  'github.com', 'stackoverflow.com', 'reddit.com', 'wikipedia.org',
  'netflix.com', 'spotify.com', 'zoom.us', 'dropbox.com', 'adobe.com'
];

// Initialize and load persisted legitimate domains from storage
const initializeDomainsDB = async () => {
  try {
    // Load persisted domains from storage
    const result = await chrome.storage.local.get(['legitimateDomainsDB']);
    
    if (result.legitimateDomainsDB && typeof result.legitimateDomainsDB === 'object') {
      legitimateDomainsDB = result.legitimateDomainsDB;
      console.log('LinkGuard: Loaded', Object.keys(legitimateDomainsDB).length, 'verified domains from storage');
    } else {
      legitimateDomainsDB = {};
    }
    
    // Add common domains if not already present
    const commonDomains = [
      'google.com', 'facebook.com', 'amazon.com', 'apple.com', 
      'microsoft.com', 'paypal.com', 'chase.com', 'wellsfargo.com',
      'bankofamerica.com', 'citibank.com', 'linkedin.com', 'twitter.com',
      'github.com', 'dropbox.com', 'netflix.com', 'spotify.com',
      'instagram.com', 'whatsapp.com', 'tiktok.com', 'snapchat.com',
      'reddit.com', 'yahoo.com', 'bing.com', 'duckduckgo.com'
    ];
    
    let added = 0;
    commonDomains.forEach(domain => {
      if (!legitimateDomainsDB[domain]) {
        legitimateDomainsDB[domain] = {
          owner: domain.split('.')[0],
          trustScore: 100,
          lastVerified: Date.now(),
          verificationCount: 1,
          source: 'builtin'
        };
        added++;
      }
    });
    
    if (added > 0) {
      await saveLegitimateDomainsDB();
      console.log('LinkGuard: Added', added, 'common domains to database');
    }
  } catch (error) {
    console.error('LinkGuard: Failed to initialize domains database:', error);
    legitimateDomainsDB = {};
  }
};

// Save legitimate domains database to persistent storage
const saveLegitimateDomainsDB = async () => {
  try {
    await chrome.storage.local.set({ legitimateDomainsDB: legitimateDomainsDB });
    dbDirty = false;
    console.log('LinkGuard: Saved', Object.keys(legitimateDomainsDB).length, 'domains to storage');
  } catch (error) {
    console.error('LinkGuard: Failed to save domains database:', error);
  }
};

// Add a domain to the legitimate domains database
const addLegitmateDomain = (domain, owner, trustScore, source = 'learned') => {
  if (!domain) return;
  
  const normalizedDomain = domain.replace('www.', '').toLowerCase();
  
  if (legitimateDomainsDB[normalizedDomain]) {
    // Update existing entry
    legitimateDomainsDB[normalizedDomain].lastVerified = Date.now();
    legitimateDomainsDB[normalizedDomain].verificationCount = 
      (legitimateDomainsDB[normalizedDomain].verificationCount || 0) + 1;
    if (trustScore > legitimateDomainsDB[normalizedDomain].trustScore) {
      legitimateDomainsDB[normalizedDomain].trustScore = trustScore;
    }
  } else {
    // Add new entry
    legitimateDomainsDB[normalizedDomain] = {
      owner: owner || normalizedDomain,
      trustScore: trustScore,
      lastVerified: Date.now(),
      verificationCount: 1,
      source: source
    };
    console.log('LinkGuard: Added new trusted domain:', normalizedDomain, 'Score:', trustScore);
  }
  
  dbDirty = true;
};

initializeDomainsDB();

// Load OpenRouter API key from storage on startup
chrome.storage.sync.get(['openRouterApiKey', 'aiModel'], (result) => {
  if (chrome.runtime.lastError) {
    console.error('LinkGuard: Failed to load settings:', chrome.runtime.lastError);
    return;
  }
  
  if (result.openRouterApiKey) {
    openRouterAPIKey = result.openRouterApiKey;
  }
});

// Listen for storage changes
chrome.storage.onChanged.addListener((changes) => {
  try {
    if (changes.openRouterApiKey) {
      openRouterAPIKey = changes.openRouterApiKey.newValue;
    }
  } catch (error) {
    console.error('LinkGuard: Storage change listener error:', error);
  }
});

// AI-powered link verification using OpenRouter
async function verifyLinkWithAI(url, context) {
  try {
    // Validate URL first
    if (!url || typeof url !== 'string') {
      return {
        safe: null,
        score: 50,
        message: 'Invalid URL provided',
        owner: null,
        confidence: 0
      };
    }
    
    // Handle mailto: and other non-http URLs
    if (url.toLowerCase().startsWith('mailto:')) {
      return {
        safe: true,
        score: 100,
        message: 'Email link - safe',
        owner: null,
        confidence: 100
      };
    }
    
    // Handle tel: links
    if (url.toLowerCase().startsWith('tel:')) {
      return {
        safe: true,
        score: 100,
        message: 'Phone link - safe',
        owner: null,
        confidence: 100
      };
    }
    
    // Skip verification for non-http(s) URLs
    if (!url.startsWith('http')) {
      return {
        safe: true,
        score: 100,
        message: 'Non-web URL - safe',
        owner: null,
        confidence: 100
      };
    }

    // Extract domain from URL
    let urlObj, domain;
    try {
      urlObj = new URL(url);
      domain = urlObj.hostname.replace('www.', '');
    } catch (err) {
      console.error('LinkGuard: URL parsing error:', err);
      return {
        safe: false,
        score: 30,
        message: 'Malformed URL detected',
        owner: null,
        confidence: 50
      };
    }
    
    // Fast-track for trusted domains (no API call needed)
    const isTrusted = TRUSTED_DOMAINS.some(trusted => 
      domain === trusted || domain.endsWith('.' + trusted)
    );
    if (isTrusted) {
      return {
        safe: true,
        score: 100,
        message: 'Verified trusted domain',
        owner: domain,
        confidence: 100
      };
    }
    
    // Check cache first
    const cacheKey = `${domain}_${context}`;
    if (cache.has(cacheKey)) {
      const cached = cache.get(cacheKey);
      if (Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.result;
      }
    }
    
    // Check against local database first (PRIORITY - instant response)
    const normalizedDomain = domain.toLowerCase();
    if (legitimateDomainsDB[normalizedDomain]) {
      const dbEntry = legitimateDomainsDB[normalizedDomain];
      
      // Check if entry is not too old (refresh after 30 days)
      const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
      if (dbEntry.lastVerified > thirtyDaysAgo) {
        const result = {
          safe: true,
          score: dbEntry.trustScore,
          message: 'Known legitimate domain (verified locally)',
          owner: dbEntry.owner,
          confidence: 100,
          source: 'local_db'
        };
        
        // Update last verified timestamp
        addLegitmateDomain(normalizedDomain, dbEntry.owner, dbEntry.trustScore, dbEntry.source);
        
        // Cache the result
        try {
          cache.set(cacheKey, { timestamp: Date.now(), result });
        } catch (cacheError) {
          console.error('LinkGuard: Cache error:', cacheError);
        }
        return result;
      }
    }
    
    // Check for typosquatting
    const typosquattingCheck = checkTyposquatting(domain);
    if (typosquattingCheck.suspicious) {
      const result = {
        safe: false,
        score: 20,
        message: `Possible typosquatting attempt: ${typosquattingCheck.similarTo}`,
        owner: typosquattingCheck.similarTo,
        confidence: 90
      };
      
      try {
        cache.set(cacheKey, { timestamp: Date.now(), result });
      } catch (cacheError) {
        console.error('LinkGuard: Cache error:', cacheError);
      }
      return result;
    }
    
    // Prioritize basic checks for speed (AI is backup)
    const basicResult = basicLinkCheck(url);
    
    // If basic check is very confident and SAFE, add to database
    if (basicResult.score >= 80 && basicResult.safe) {
      addLegitmateDomain(domain, null, basicResult.score, 'basic_check');
    }
    
    // If basic check is very confident, return immediately
    if (basicResult.score >= 70 || basicResult.score <= 40) {
      try {
        cache.set(cacheKey, { timestamp: Date.now(), result: basicResult });
      } catch (cacheError) {
        console.error('LinkGuard: Cache error:', cacheError);
      }
      return basicResult;
    }
    
    // Use OpenRouter AI for verification if API key exists
    if (openRouterAPIKey) {
      try {
        const aiResult = await callOpenRouterVerification(url, domain, context);
        
        // Cache the result if confident
        if (aiResult && aiResult.confidence > 60) {
          try {
            cache.set(cacheKey, { timestamp: Date.now(), result: aiResult });
            
            // Add to persistent database if safe and very confident (80+)
            if (aiResult.safe && aiResult.confidence >= 80 && aiResult.score >= 80) {
              addLegitmateDomain(
                domain, 
                aiResult.owner || domain, 
                aiResult.score,
                'ai_verified'
              );
            }
          } catch (cacheError) {
            console.error('LinkGuard: Cache error:', cacheError);
          }
        }
        
        return aiResult;
      } catch (aiError) {
        console.error('LinkGuard: AI verification error:', aiError);
        // Fall through to basic checks
      }
    }
    
    // Fallback to basic checks if no API key or AI failed
    const result = basicLinkCheck(url);
    try {
      cache.set(cacheKey, { timestamp: Date.now(), result });
    } catch (cacheError) {
      console.error('LinkGuard: Cache error:', cacheError);
    }
    return result;
  } catch (error) {
    console.error('LinkGuard: AI verification failed:', error);
    // Return safe default to avoid blocking legitimate sites
    return {
      safe: null,
      score: 50,
      message: 'Verification service unavailable - proceed with caution',
      owner: null,
      confidence: 0,
      error: true
    };
  }
}

// OpenRouter AI verification with queue system
async function callOpenRouterVerification(url, domain, context) {
  return new Promise((resolve) => {
    apiCallQueue.push({
      url,
      domain,
      context,
      resolve,
      timestamp: Date.now()
    });
    
    if (!isProcessingQueue) {
      processQueue();
    }
  });
}

async function processQueue() {
  if (apiCallQueue.length === 0) {
    isProcessingQueue = false;
    return;
  }
  
  isProcessingQueue = true;
  
  // Remove old queued items (older than 30 seconds)
  const now = Date.now();
  apiCallQueue = apiCallQueue.filter(item => now - item.timestamp < 30000);
  
  if (apiCallQueue.length === 0) {
    isProcessingQueue = false;
    return;
  }
  
  const item = apiCallQueue.shift();
  
  try {
    // Get model from storage or use default
    let model = "arcee-ai/trinity-large-preview:free";
    try {
      const settings = await chrome.storage.sync.get(['aiModel']);
      if (settings && settings.aiModel) {
        model = settings.aiModel;
      }
    } catch (storageError) {
      console.error('LinkGuard: Storage error, using default model:', storageError);
    }
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // Reduced to 8 seconds
    
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${openRouterAPIKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/linkguard-ai",
        "X-Title": "LinkGuard AI Extension"
      },
      body: JSON.stringify({
        model: model,
        messages: [
          {
            role: "system",
            content: `You are a cybersecurity expert. Analyze URLs for phishing. Respond with JSON only: {
              "safe": boolean,
              "confidence": number (0-100),
              "message": "brief explanation",
              "claimed_owner": "company name if impersonated or null",
              "risk_factors": ["factor1", "factor2"]
            }`
          },
          {
            role: "user",
            content: `URL: ${item.url}\nDomain: ${item.domain}\nContext: ${item.context || 'unknown'}`
          }
        ],
        temperature: 0.3,
        max_tokens: 300,
        response_format: { type: "json_object" }
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unable to get error details');
      console.error('LinkGuard: OpenRouter API error:', response.status, errorText);
      throw new Error(`API request failed: ${response.status}`);
    }

    const data = await response.json();
    
    // Parse AI response
    let aiAnalysis;
    try {
      if (!data.choices || !data.choices[0] || !data.choices[0].message) {
        throw new Error('Invalid API response structure');
      }
      aiAnalysis = JSON.parse(data.choices[0].message.content);
    } catch (e) {
      console.error('LinkGuard: Failed to parse AI response:', e);
      aiAnalysis = {
        safe: null,
        confidence: 50,
        message: 'Analysis parsing failed - unable to verify',
        claimed_owner: null,
        risk_factors: ['Unable to parse AI response']
      };
    }
    
    // Validate and sanitize the response
    const result = {
      safe: aiAnalysis.safe === true,
      score: Math.min(100, Math.max(0, aiAnalysis.confidence || 50)),
      message: aiAnalysis.message || 'AI analysis completed',
      owner: aiAnalysis.claimed_owner || null,
      confidence: Math.min(100, Math.max(0, aiAnalysis.confidence || 50)),
      risk_factors: Array.isArray(aiAnalysis.risk_factors) ? aiAnalysis.risk_factors : []
    };
    
    // Track usage if available
    if (data.usage) {
      try {
        updateTokenUsage(data.usage);
      } catch (usageError) {
        console.error('LinkGuard: Usage tracking error:', usageError);
      }
    }
    
    item.resolve(result);
    
  } catch (error) {
    console.error('LinkGuard: OpenRouter API call failed:', error);
    
    // Fallback to basic check
    try {
      const basicResult = basicLinkCheck(item.url);
      basicResult.message = 'AI unavailable - ' + basicResult.message;
      item.resolve(basicResult);
    } catch (fallbackError) {
      console.error('LinkGuard: Fallback check failed:', fallbackError);
      item.resolve({
        safe: null,
        score: 50,
        message: 'Verification failed - proceed with caution',
        owner: null,
        confidence: 0
      });
    }
  }
  
  // Process next item after delay (rate limiting) - reduced for faster processing
  setTimeout(() => processQueue(), 500); // Reduced from 1500ms to 500ms
}

// Basic link checks as fallback - optimized for speed
function basicLinkCheck(url) {
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname;
    const fullUrl = url.toLowerCase();
    
    let score = 70; // Start at 70 for faster basic checks
    let issues = [];
    let riskFactors = [];
    
    // Check for IP address instead of domain
    if (/^\d+\.\d+\.\d+\.\d+$/.test(domain)) {
      score -= 40;
      issues.push('IP address used instead of domain name');
      riskFactors.push('ip_address_domain');
    }
    
    // Check for excessive subdomains
    const subdomainCount = domain.split('.').length - 2;
    if (subdomainCount > 3) {
      score -= 25;
      issues.push('Unusual number of subdomains');
      riskFactors.push('excessive_subdomains');
    }
    
    // Check for URL shorteners
    const shorteners = ['bit.ly', 'tinyurl.com', 'goo.gl', 'ow.ly', 'is.gd', 't.co', 'tiny.cc'];
    if (shorteners.some(s => domain.includes(s))) {
      score -= 25;
      issues.push('URL shortener detected - destination hidden');
      riskFactors.push('url_shortener');
    }
    
    // Check for suspicious TLDs
    const suspiciousTLDs = ['.xyz', '.top', '.club', '.online', '.site', '.work', '.click', '.download', '.tk', '.ml', '.ga'];
    if (suspiciousTLDs.some(tld => domain.endsWith(tld))) {
      score -= 20;
      issues.push('Suspicious TLD');
      riskFactors.push('suspicious_tld');
    }
    
    // Check for HTTPS
    if (urlObj.protocol !== 'https:') {
      score -= 15;
      issues.push('No HTTPS encryption');
      riskFactors.push('no_https');
    }
    
    // Check for @ symbol in URL (can indicate username in URL)
    if (fullUrl.includes('@')) {
      score -= 20;
      issues.push('Contains @ symbol - possible credential stealing');
      riskFactors.push('contains_at_symbol');
    }
    
    // Check for very long URLs (often malicious)
    if (url.length > 200) {
      score -= 10;
      issues.push('Unusually long URL');
      riskFactors.push('long_url');
    }
    
    return {
      safe: score >= 60,
      score: Math.max(0, Math.min(100, score)),
      message: issues.length > 0 ? issues.join('; ') : 'Basic security checks passed',
      owner: null,
      confidence: score,
      risk_factors: riskFactors
    };
  } catch (error) {
    return {
      safe: false,
      score: 30,
      message: 'Invalid URL format',
      owner: null,
      confidence: 30,
      risk_factors: ['invalid_url']
    };
  }
}

// Typosquatting detection
function checkTyposquatting(domain) {
  const suspicious = {
    suspicious: false,
    similarTo: null,
    similarity: 0
  };
  
  // Common typosquatting techniques with regex patterns
  const techniques = [
    { pattern: /g0+gle\.com/i, legitimate: 'google.com' },
    { pattern: /g00+gle\.com/i, legitimate: 'google.com' },
    { pattern: /faceb00+k\.com/i, legitimate: 'facebook.com' },
    { pattern: /paypa[liI1]+\.com/i, legitimate: 'paypal.com' },
    { pattern: /micros0+ft\.com/i, legitimate: 'microsoft.com' },
    { pattern: /app[liI1]+\.com/i, legitimate: 'apple.com' },
    { pattern: /ama[sz]0+n\.com/i, legitimate: 'amazon.com' },
    { pattern: /netfl[iI1]x\.com/i, legitimate: 'netflix.com' }
  ];
  
  for (const technique of techniques) {
    if (technique.pattern.test(domain)) {
      suspicious.suspicious = true;
      suspicious.similarTo = technique.legitimate;
      suspicious.similarity = 90;
      return suspicious;
    }
  }
  
  // Check for homograph attacks (similar looking characters)
  const homographs = {
    'а': 'a', // Cyrillic a
    'е': 'e', // Cyrillic e
    'о': 'o', // Cyrillic o
    'р': 'p', // Cyrillic p
    'с': 'c', // Cyrillic c
    'у': 'y', // Cyrillic y
    'х': 'x'  // Cyrillic x
  };
  
  for (const [cyrillic, latin] of Object.entries(homographs)) {
    if (domain.includes(cyrillic)) {
      suspicious.suspicious = true;
      suspicious.similarTo = domain.replace(new RegExp(cyrillic, 'g'), latin);
      suspicious.similarity = 70;
      return suspicious;
    }
  }
  
  // Levenshtein distance check for common domains
  const commonDomains = Object.keys(legitimateDomainsDB);
  for (const legitDomain of commonDomains) {
    const distance = levenshteinDistance(domain, legitDomain);
    if (distance <= 2 && distance > 0) {
      suspicious.suspicious = true;
      suspicious.similarTo = legitDomain;
      suspicious.similarity = 100 - (distance * 10);
      break;
    }
  }
  
  return suspicious;
}

// Levenshtein distance calculation
function levenshteinDistance(a, b) {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  
  const matrix = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
  
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[b.length][a.length];
}

// Track token usage
async function updateTokenUsage(usage) {
  try {
    chrome.storage.local.get(['totalTokens', 'apiCalls', 'totalCost'], (data) => {
      if (chrome.runtime.lastError) {
        console.error('LinkGuard: Usage tracking error:', chrome.runtime.lastError);
        return;
      }
      
      const updated = {
        totalTokens: (data.totalTokens || 0) + (usage.total_tokens || 0),
        apiCalls: (data.apiCalls || 0) + 1,
        lastUsage: Date.now()
      };
      chrome.storage.local.set(updated, () => {
        if (chrome.runtime.lastError) {
          console.error('LinkGuard: Failed to save usage:', chrome.runtime.lastError);
        }
      });
    });
  } catch (error) {
    console.error('LinkGuard: Token usage update error:', error);
  }
}

// Listen for navigation events
chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  try {
    // Skip chrome://, about:, and other internal pages
    if (details.url.startsWith('chrome://') || 
        details.url.startsWith('about:') || 
        details.url.startsWith('edge://') ||
        details.url.startsWith('brave://') ||
        details.url.startsWith('mailto:') ||
        details.url.startsWith('tel:')) {
      return;
    }
    
    if (details.frameId === 0) { // Main frame only
      try {
        const result = await verifyLinkWithAI(details.url, 'navigation');
        
        if (!result.safe && result.score < 60) {
          // Show warning notification
          try {
            chrome.notifications.create({
              type: 'basic',
              iconUrl: 'icons/warning128.png',
              title: '⚠️ Potential Phishing Detected',
              message: `This site (${new URL(details.url).hostname}) appears suspicious. Proceed with caution!`,
              priority: 2,
              buttons: [
                { title: 'View Details' },
                { title: 'Proceed Anyway' }
              ]
            });
          } catch (notifError) {
            console.error('LinkGuard: Notification error:', notifError);
          }
          
          // Store for content script
          await chrome.storage.local.set({
            'pendingWarning': {
              url: details.url,
              result: result,
              tabId: details.tabId,
              timestamp: Date.now()
            }
          });
          
          updateStats({ threats: 1 });
        }
        
        updateStats({ scanned: 1 });
      } catch (error) {
        console.error('LinkGuard: Navigation check failed:', error);
      }
    }
  } catch (error) {
    console.error('LinkGuard: Navigation listener error:', error);
  }
});

// Handle notification button clicks
chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  if (buttonIndex === 0) {
    // Open options page with details
    chrome.runtime.openOptionsPage();
  }
});

// Handle messages from content scripts and popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  try {
    if (request.action === 'verifyLink') {
      verifyLinkWithAI(request.url, request.context || 'user_action')
        .then(result => {
          sendResponse(result);
        })
        .catch(error => {
          console.error('LinkGuard: Verification error:', error);
          try {
            sendResponse(basicLinkCheck(request.url));
          } catch (fallbackError) {
            console.error('LinkGuard: Fallback error:', fallbackError);
            sendResponse({
              safe: null,
              score: 50,
              message: 'Verification unavailable',
              owner: null,
              confidence: 0
            });
          }
        });
      return true; // Required for async response
    }
    
    if (request.action === 'getSettings') {
      chrome.storage.sync.get(null, (result) => {
        if (chrome.runtime.lastError) {
          console.error('LinkGuard: Get settings error:', chrome.runtime.lastError);
          sendResponse({});
        } else {
          sendResponse(result);
        }
      });
      return true;
    }
    
    if (request.action === 'updateStats') {
      updateStats(request.stats);
      sendResponse({ success: true });
    }
    
    if (request.action === 'checkApiKey') {
      sendResponse({ hasKey: !!openRouterAPIKey });
      return true;
    }
    
    if (request.action === 'clearCache') {
      try {
        cache.clear();
        sendResponse({ success: true });
      } catch (error) {
        console.error('LinkGuard: Clear cache error:', error);
        sendResponse({ success: false, error: error.message });
      }
      return true;
    }
    
    if (request.action === 'getDatabaseStats') {
      try {
        const stats = {
          totalDomains: Object.keys(legitimateDomainsDB).length,
          learnedDomains: Object.values(legitimateDomainsDB).filter(d => d.source !== 'builtin').length,
          builtinDomains: Object.values(legitimateDomainsDB).filter(d => d.source === 'builtin').length,
          cacheSize: cache.size
        };
        sendResponse(stats);
      } catch (error) {
        console.error('LinkGuard: Get stats error:', error);
        sendResponse({ error: error.message });
      }
      return true;
    }
    
    if (request.action === 'clearLearnedDomains') {
      try {
        let cleared = 0;
        for (const [domain, entry] of Object.entries(legitimateDomainsDB)) {
          if (entry.source !== 'builtin') {
            delete legitimateDomainsDB[domain];
            cleared++;
          }
        }
        saveLegitimateDomainsDB();
        sendResponse({ success: true, cleared: cleared });
      } catch (error) {
        console.error('LinkGuard: Clear learned domains error:', error);
        sendResponse({ success: false, error: error.message });
      }
      return true;
    }
  } catch (error) {
    console.error('LinkGuard: Message handler error:', error);
    sendResponse({ error: error.message });
  }
});

// Update statistics
async function updateStats(newStats) {
  try {
    chrome.storage.local.get(['linksScanned', 'threatsBlocked', 'trustedSites'], (data) => {
      if (chrome.runtime.lastError) {
        console.error('LinkGuard: Stats get error:', chrome.runtime.lastError);
        return;
      }
      
      const updated = {
        linksScanned: (data.linksScanned || 0) + (newStats.scanned || 0),
        threatsBlocked: (data.threatsBlocked || 0) + (newStats.threats || 0),
        trustedSites: (data.trustedSites || 0) + (newStats.trusted || 0)
      };
      
      chrome.storage.local.set(updated, () => {
        if (chrome.runtime.lastError) {
          console.error('LinkGuard: Stats save error:', chrome.runtime.lastError);
        }
      });
    });
  } catch (error) {
    console.error('LinkGuard: Stats update error:', error);
  }
}

// Clean up old cache entries periodically
setInterval(() => {
  try {
    const now = Date.now();
    for (const [key, value] of cache.entries()) {
      if (now - value.timestamp > CACHE_TTL) {
        cache.delete(key);
      }
    }
  } catch (error) {
    console.error('LinkGuard: Cache cleanup error:', error);
  }
}, 3600000); // Clean up every hour

// Periodically save the database if it has changes
setInterval(async () => {
  if (dbDirty) {
    await saveLegitimateDomainsDB();
  }
}, 60000); // Check every minute

// Clean up very old entries from database (older than 90 days)
setInterval(async () => {
  try {
    const ninetyDaysAgo = Date.now() - (90 * 24 * 60 * 60 * 1000);
    let cleaned = 0;
    
    for (const [domain, entry] of Object.entries(legitimateDomainsDB)) {
      // Keep builtin domains, only clean learned ones
      if (entry.source !== 'builtin' && entry.lastVerified < ninetyDaysAgo) {
        delete legitimateDomainsDB[domain];
        cleaned++;
      }
    }
    
    if (cleaned > 0) {
      console.log('LinkGuard: Cleaned', cleaned, 'old domains from database');
      await saveLegitimateDomainsDB();
    }
  } catch (error) {
    console.error('LinkGuard: Database cleanup error:', error);
  }
}, 86400000); // Clean up once per day

// Optional: Batch verification for multiple links
async function batchVerifyLinks(urls) {
  const results = [];
  for (const url of urls) {
    const result = await verifyLinkWithAI(url, 'batch');
    results.push({ url, ...result });
  }
  return results;
}

console.log('LinkGuard AI background service worker loaded');