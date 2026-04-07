// CMD·AI Bridge — Background v3.0
'use strict';

chrome.runtime.onInstalled.addListener(function() {
  console.log('[CMD Bridge] v3.0 instalado');
});

chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if (msg.type !== 'candle' && msg.type !== 'history_init' && msg.type !== 'meta') {
    sendResponse({ok:false}); return true;
  }

  var type     = msg.type;
  var color    = msg.color;
  var strength = msg.strength || 5.0;
  var ohlc     = msg.ohlc   || null;
  var deal     = msg.deal   || null;
  var candles  = msg.candles|| null; // history_init
  var meta     = msg.data   || null; // meta messages

  if (type === 'candle') {
    console.log('[CMD Bridge]', color, 'str='+strength,
      ohlc ? 'ticks='+ohlc.ticks : '', deal ? (deal.win?'WIN':'LOSS') : '');
  }

  chrome.tabs.query({}, function(tabs) {
    tabs.forEach(function(tab) {
      if (!tab.url) return;
      var url = tab.url.toLowerCase();
      var isCMD = (url.indexOf('file:') >= 0 && url.indexOf('index.html') >= 0) ||
                  url.indexOf('localhost')  >= 0 ||
                  url.indexOf('127.0.0.1')  >= 0 ||
                  (url.indexOf('file:') >= 0 && url.indexOf('/index') >= 0);

      console.log('[CMD Bridge] Tab:', tab.url.substring(0,70), '→', isCMD?'OK':'skip');
      if (!isCMD) return;

      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: function(t, c, s, o, d, hist, m) {
          if (t === 'history_init') {
            if (typeof window.initHistory === 'function') {
              window.initHistory(hist);
              console.log('[CMD Bridge] initHistory:', hist.length);
            }
            return 'history_init';
          }
          if (t === 'meta') {
            if (typeof window.receiveMeta === 'function') window.receiveMeta(m);
            return 'meta';
          }
          // candle
          if (typeof window.quickAddCandle === 'function') {
            window.quickAddCandle(c, s, o, d);
            return 'direct';
          }
          // localStorage fallback
          var data = { color:c, strength:s, ohlc:o, deal:d, timestamp:Date.now() };
          localStorage.setItem('cmd-candle',    JSON.stringify(data));
          localStorage.setItem('cmd-candle-ts', String(Date.now()));
          window.dispatchEvent(new StorageEvent('storage', {
            key:'cmd-candle', newValue:JSON.stringify(data), storageArea:localStorage
          }));
          return 'storage';
        },
        args: [type, color, strength, ohlc, deal, candles, meta],
        world: 'MAIN'
      }).catch(function(e){ console.log('[CMD Bridge] Error:', e.message); });
    });
  });

  sendResponse({ ok: true });
  return true;
});
