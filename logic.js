// CMD·AI Engine v2.0
// Aprende de: OHLC + Ticks + Velocidad + Spread + Multiactivo + Deals + Sesión
'use strict';

// ── Estado ─────────────────────────────────────────────────────
var candles      = [];   // historial de velas
var priceHistory = [];   // precios de cierre
var aiMemory     = {};   // {patron: {G:n, R:n, total:n}}
var sessionLog   = [];   // {pred, actual, conf, ts}
var dealLog      = [];   // deals reales de PO
var _lastPred    = null;
var _payoutPct   = null;  // % payout actual (ej: 85)
var _breakEven   = null;  // % mínimo de aciertos para ser rentable

var CFG = {
  patternLen : 4,
  minConf    : 52,
  tpMult     : 1.8,
  slMult     : 1.0,
  memMax     : 2000,
  priceBase  : 1000,
};

// ════════════════════════════════════════════════════════════════
// ENTRADA — desde Bridge o manual
// ════════════════════════════════════════════════════════════════
function quickAddCandle(color, strength, ohlc, deal) {
  color    = (color||'G').toUpperCase();
  // Fuerza continua 0.0-10.0 desde Bridge, o 5.0 como neutro para entrada manual
  strength = parseFloat(strength) || 5.0;
  ohlc     = ohlc || null;
  deal     = deal || null;

  // Registrar deal si viene
  if (deal) {
    dealLog.push({ win:deal.win, payout:deal.payout, profit:deal.profit,
                   rr:deal.rr, ts:Date.now() });
    if (dealLog.length > 200) dealLog.shift();
  }

  _resolveLastPrediction(color);

  var tick = {
    color     : color,
    str       : strength,
    ts        : Date.now(),
    // OHLC real
    open      : ohlc ? ohlc.open       : null,
    high      : ohlc ? ohlc.high       : null,
    low       : ohlc ? ohlc.low        : null,
    close     : ohlc ? ohlc.close      : null,
    // Cuerpo y mechas
    bodyRatio : ohlc ? ohlc.bodyRatio  : null,
    wickRatio : ohlc ? ohlc.wickRatio  : null,
    wickTop   : ohlc ? ohlc.wickTop    : null,
    wickBot   : ohlc ? ohlc.wickBottom : null,
    // Volumen
    ticks     : ohlc ? ohlc.ticks      : null,
    tickSpeed : ohlc ? ohlc.tickSpeed  : null,
    // Spread
    spread    : ohlc ? ohlc.spread     : null,
    spreadMult: ohlc ? ohlc.spreadMult : null,
    // Correlaciones
    corr      : ohlc ? ohlc.correlations : null,
    // Sesión
    session   : ohlc ? ohlc.session    : null,
  };
  candles.push(tick);

  // Precio real o sintético
  if (ohlc && ohlc.close) {
    priceHistory.push(ohlc.close);
  } else {
    var last = priceHistory.length ? priceHistory[priceHistory.length-1] : CFG.priceBase;
    var move = (strength/10)*0.8 + Math.random()*0.2; // str 0-10 → movimiento 0-0.8%
    priceHistory.push(parseFloat((color==='G'
      ? last*(1+move/100)
      : last*(1-move/100)).toFixed(5)));
  }

  _learnPattern();
  _predict();
  render();
}
window.quickAddCandle = quickAddCandle;

// ════════════════════════════════════════════════════════════════
// APRENDIZAJE
// ════════════════════════════════════════════════════════════════
function _learnPattern() {
  var n = candles.length;
  if (n < CFG.patternLen + 1) return;
  var seq     = candles.slice(n-CFG.patternLen-1, n-1).map(function(c){ return c.color; }).join('');
  var outcome = candles[n-1].color;
  if (!aiMemory[seq]) aiMemory[seq] = {G:0,R:0,total:0};
  aiMemory[seq][outcome]++;
  aiMemory[seq].total++;
  var keys = Object.keys(aiMemory);
  if (keys.length > CFG.memMax) {
    var mk = keys.reduce(function(a,b){ return aiMemory[a].total<aiMemory[b].total?a:b; });
    delete aiMemory[mk];
  }
}

// ════════════════════════════════════════════════════════════════
// PREDICCIÓN — 6 factores
// ════════════════════════════════════════════════════════════════
function _predict() {
  var n = candles.length;
  if (n < CFG.patternLen) { window._pred = null; return; }

  var scores = {G:0, R:0};
  var weight  = 0;

  // ── F1: Memoria de patrones (40%) ────────────────────────────
  var seq = candles.slice(-CFG.patternLen).map(function(c){ return c.color; }).join('');
  var mem = aiMemory[seq];
  if (mem && mem.total >= 3) {
    var w = Math.min(1, mem.total/20);
    scores.G += (mem.G/mem.total) * 40 * w;
    scores.R += (mem.R/mem.total) * 40 * w;
    weight   += 40 * w;
  }
  // Sub-patrones 3 y 2
  for (var pl=CFG.patternLen-1; pl>=2; pl--) {
    var sub = candles.slice(-pl).map(function(c){ return c.color; }).join('');
    var sm  = aiMemory[sub];
    if (sm && sm.total>=2) {
      var sw = (pl/CFG.patternLen)*12;
      scores.G += (sm.G/sm.total)*sw; scores.R += (sm.R/sm.total)*sw; weight+=sw;
    }
  }

  // ── F2: Sentimiento momentum (25%) ───────────────────────────
  var sent = _calcSentiment();
  window._sentiment = sent;
  if (sent.dir==='G'){ scores.G+=sent.strength*25; scores.R+=(1-sent.strength)*25; }
  else               { scores.R+=sent.strength*25; scores.G+=(1-sent.strength)*25; }
  weight += 25;

  // ── F2b: Divergencia volumen (modifica) ──────────────────────
  if (sent.divergence==='bearish'){ scores.G=Math.max(0,scores.G-15); scores.R+=10; }
  if (sent.divergence==='bullish'){ scores.R=Math.max(0,scores.R-15); scores.G+=10; }

  // ── F3: TP/SL estructura (15%) ───────────────────────────────
  var tpsl = _calcTPSL();
  window._tpsl = tpsl;
  if (tpsl && tpsl.bias) {
    var tw = Math.min(15, tpsl.rrRatio*8);
    tpsl.bias==='G' ? scores.G+=tw : scores.R+=tw;
    weight += tw;
  }

  // ── F4: Spread (penaliza si spread alto = mercado inestable) ─
  var spreadFactor = _calcSpreadFactor();
  window._spreadFactor = spreadFactor;
  if (spreadFactor.high) {
    // Spread expandido → reducir confianza general
    scores.G *= 0.85; scores.R *= 0.85;
  }

  // ── F5: Correlaciones multiactivo (bonus confirmación) ───────
  var corrBonus = _calcCorrBonus();
  scores.G += corrBonus.G; scores.R += corrBonus.R;

  // ── F6: Sesión de mercado (multiplica fiabilidad) ─────────────
  var sessFactor = _calcSessionFactor();
  window._session = sessFactor;
  if (sessFactor.multiplier < 1) {
    scores.G *= sessFactor.multiplier;
    scores.R *= sessFactor.multiplier;
  }

  // ── Decisión final ────────────────────────────────────────────
  var total = scores.G + scores.R || 1;
  var probG = scores.G / total;
  var probR = scores.R / total;
  var dir   = probG >= probR ? 'G' : 'R';
  var conf  = Math.round(Math.max(probG, probR) * 100);
  if (weight < 20) conf = Math.min(conf, 58);

  _lastPred = {
    dir:dir, conf:conf,
    probG:Math.round(probG*100), probR:Math.round(probR*100),
    divergence: sent.divergence||null,
    spreadHigh: spreadFactor.high||false,
    session   : sessFactor,
    ts        : Date.now()
  };
  window._pred = _lastPred;
}

function _resolveLastPrediction(actualColor) {
  if (!_lastPred) return;
  sessionLog.push({ pred:_lastPred.dir, actual:actualColor,
                    conf:_lastPred.conf, hit:_lastPred.dir===actualColor, ts:_lastPred.ts });
  if (sessionLog.length > 500) sessionLog.shift();
  _lastPred = null;
}

// ════════════════════════════════════════════════════════════════
// SENTIMIENTO — ponderado por ticks + velocidad + cuerpo
// ════════════════════════════════════════════════════════════════
function _calcSentiment() {
  var n   = candles.length;
  var win = Math.min(n, 10);
  if (win===0) return {dir:'G',strength:0.5,score:0,bull:50,bear:50};

  var recent = candles.slice(-win);
  var bp=0, rp=0;
  var tf = window._tf || 60;

  recent.forEach(function(ck, i) {
    var age      = (win-i)/win;
    var bodyW    = ck.bodyRatio!==null ? 0.5+ck.bodyRatio*0.5 : 1;
    var tickW    = 1;
    if (ck.ticks!==null) {
      var exp = tf*0.8;
      tickW = Math.min(1.4, 0.6+(ck.ticks/exp)*0.8);
    }
    var speedW = 1;
    if (ck.tickSpeed!==null) {
      speedW = Math.min(1.3, 0.7+ck.tickSpeed*0.1);
    }
    // str es 0-10 continuo — normalizar a 0-1 para ponderación coherente
    var strNorm = Math.min(1.0, ck.str / 10.0);
    var pts = strNorm * age * bodyW * tickW * speedW;
    ck.color==='G' ? bp+=pts : rp+=pts;
  });

  var total = bp+rp||1;
  var bf=bp/total, rf=rp/total;
  var divergence = _detectVolumeDivergence();

  return {
    dir       : bf>=rf?'G':'R',
    strength  : Math.max(bf,rf),
    score     : Math.round((bf-rf)*100),
    bull      : Math.round(bf*100),
    bear      : Math.round(rf*100),
    divergence: divergence
  };
}

function _detectVolumeDivergence() {
  var n = candles.length;
  if (n<4) return null;
  var last3 = candles.slice(-3);
  if (last3.some(function(c){ return c.ticks===null; })) return null;
  var greens    = last3.filter(function(c){ return c.color==='G'; }).length;
  var avgTicks  = last3.reduce(function(s,c){ return s+c.ticks; },0)/3;
  var prevTicks = n>=4 && candles[n-4].ticks!==null ? candles[n-4].ticks : avgTicks;
  var tickTrend = avgTicks>prevTicks?'up':'down';
  var priceTrend= greens>=2?'up':'down';
  if (priceTrend==='up'   && tickTrend==='down') return 'bearish';
  if (priceTrend==='down' && tickTrend==='up')   return 'bullish';
  return null;
}

// ════════════════════════════════════════════════════════════════
// TP/SL con ATR real
// ════════════════════════════════════════════════════════════════
function _calcTPSL() {
  var px = priceHistory;
  if (px.length<5) return null;
  var win=Math.min(14,candles.length), atrSum=0;
  for (var i=candles.length-win; i<candles.length; i++) {
    if (i<0) continue;
    var ck=candles[i];
    if (ck.high!==null && ck.low!==null) {
      var pc = i>0&&candles[i-1].close!==null ? candles[i-1].close : ck.open||px[i];
      atrSum += Math.max(ck.high-ck.low, Math.abs(ck.high-pc), Math.abs(ck.low-pc));
    } else {
      atrSum += Math.abs((px[i]||0)-(px[i-1]||px[i]||0));
    }
  }
  var atr  = atrSum/win || px[px.length-1]*0.001;
  var tp   = parseFloat((atr*CFG.tpMult).toFixed(5));
  var sl   = parseFloat((atr*CFG.slMult).toFixed(5));
  var rr   = parseFloat((tp/sl).toFixed(2));
  var sent = window._sentiment;
  var bias = sent ? sent.dir : null;
  var cur  = px[px.length-1];
  return { tp:tp, sl:sl, rrRatio:rr, bias:bias, curPx:cur,
           tpPx: bias==='G'?cur+tp:cur-tp,
           slPx: bias==='G'?cur-sl:cur+sl };
}

// ════════════════════════════════════════════════════════════════
// SPREAD FACTOR
// ════════════════════════════════════════════════════════════════
function _calcSpreadFactor() {
  var n = candles.length;
  if (n<3) return {high:false,mult:1};
  var recent = candles.slice(-5).filter(function(c){ return c.spreadMult!==null; });
  if (!recent.length) return {high:false,mult:1};
  var avg = recent.reduce(function(s,c){ return s+c.spreadMult; },0)/recent.length;
  return {
    high : avg > 1.8,   // spread >80% encima del promedio = evitar
    mult : parseFloat(avg.toFixed(2)),
    warn : avg > 1.4,
  };
}

// ════════════════════════════════════════════════════════════════
// CORRELACIONES MULTIACTIVO
// Bonus si otros assets confirman la misma dirección
// ════════════════════════════════════════════════════════════════
function _calcCorrBonus() {
  var n = candles.length;
  if (!n) return {G:0,R:0};
  var last = candles[n-1];
  if (!last.corr || !last.corr.length) return {G:0,R:0};
  var aligned = last.corr.filter(function(c){ return c.aligned; }).length;
  var total   = last.corr.length;
  var ratio   = total>0 ? aligned/total : 0;
  // Max 8 puntos de bonus si todos los assets apuntan igual
  var bonus = Math.round(ratio * 8);
  if (last.color==='G') return {G:bonus, R:0};
  return {G:0, R:bonus};
}

// ════════════════════════════════════════════════════════════════
// SESIÓN DE MERCADO — factor de fiabilidad
// ════════════════════════════════════════════════════════════════
function _calcSessionFactor() {
  var n = candles.length;
  var sess = n>0 && candles[n-1].session ? candles[n-1].session : null;
  if (!sess) {
    var h = new Date().getUTCHours();
    var t = h*60 + new Date().getUTCMinutes();
    if      (t>=480 && t<1020) sess = {name:'London',  overlap:t>=780&&t<1020, color:'#06b6d4'};
    else if (t>=780 && t<1320) sess = {name:'New York', overlap:t>=780&&t<1020, color:'#10b981'};
    else if (t>=0   && t<540)  sess = {name:'Tokyo',    overlap:false,           color:'#f59e0b'};
    else                        sess = {name:'Sydney',   overlap:false,           color:'#7c6fff'};
  }

  var mult = 1;
  if (sess.overlap) mult = 1.1;        // overlap = mejor liquidez
  if (sess.name==='Cerrado') mult=0.7; // fuera de sesión = menos fiable

  return {
    name       : sess.name,
    color      : sess.color,
    overlap    : sess.overlap,
    multiplier : mult,
    all        : sess.all || [sess.name],
  };
}

// ════════════════════════════════════════════════════════════════
// ACCURACY
// ════════════════════════════════════════════════════════════════
function _calcAccuracy() {
  if (!sessionLog.length) return null;
  var hits  = sessionLog.filter(function(e){ return e.hit; }).length;
  var total = sessionLog.length;
  var pct   = Math.round(hits/total*100);
  var hi    = sessionLog.filter(function(e){ return e.conf>=65; });
  var hiPct = hi.length ? Math.round(hi.filter(function(e){ return e.hit;}).length/hi.length*100) : null;
  var streak=0, lh=sessionLog[sessionLog.length-1]?sessionLog[sessionLog.length-1].hit:false;
  for (var i=sessionLog.length-1;i>=0;i--){
    if (sessionLog[i].hit===lh) streak++; else break;
  }
  // Deal accuracy
  var dealWins = dealLog.filter(function(d){ return d.win; }).length;
  var dealPct  = dealLog.length ? Math.round(dealWins/dealLog.length*100) : null;
  return { hits:hits, total:total, pct:pct, hiPct:hiPct,
           streak:streak, lastHit:lh, dealPct:dealPct, dealTotal:dealLog.length };
}

// ════════════════════════════════════════════════════════════════
// RESET
// ════════════════════════════════════════════════════════════════
function resetAll() {
  if (!confirm('¿Borrar historial y aprendizaje?')) return;
  candles=[]; priceHistory=[]; aiMemory=[]; sessionLog=[]; dealLog=[];
  _lastPred=null; window._pred=null; window._sentiment=null;
  window._tpsl=null; window._spreadFactor=null; window._session=null;
  render();
}
window.resetAll = resetAll;

function resetCandlesOnly() {
  candles=[]; priceHistory=[]; _lastPred=null;
  window._pred=null; window._sentiment=null;
  window._tpsl=null; window._spreadFactor=null;
  render();
}
window.resetCandlesOnly = resetCandlesOnly;

// ════════════════════════════════════════════════════════════════
// RENDER
// ════════════════════════════════════════════════════════════════
function render() {
  _renderSignal();
  _renderSentiment();
  _renderTPSL();
  _renderOHLC();
  _renderSpread();
  _renderSession();
  _renderCorrelations();
  _renderHistory();
  _renderAccuracy();
  _renderMemory();
  _renderPayout();
}
window.render = render;

function $(id){ return document.getElementById(id); }
function _st(id,v){ var e=$(id); if(e) e.textContent=v; }
function _sw(id,p){ var e=$(id); if(e) e.style.width=Math.max(0,Math.min(100,p))+'%'; }

function _renderSignal() {
  var pred=window._pred, n=candles.length, card=$('signal-card');
  if (!card) return;
  if (n < CFG.patternLen) {
    card.className='signal-card wait';
    _st('sig-action','⏸ ESPERAR');
    _st('sig-reason',(CFG.patternLen-n)+' velas más');
    _st('sig-conf','–'); _sw('sig-fill-g',50); _sw('sig-fill-r',50);
    _st('sig-bar-g','50%'); _st('sig-bar-r','50%');
    return;
  }
  if (!pred) return;
  var isSig = pred.conf >= CFG.minConf;
  if (!isSig) {
    card.className='signal-card wait';
    _st('sig-action','⏸ ESPERAR');
    _st('sig-reason','Sin ventaja — conf '+pred.conf+'%');
  } else if (pred.dir==='G') {
    card.className='signal-card buy';
    _st('sig-action','▲ COMPRAR');
    _st('sig-reason',_buildReason(pred));
  } else {
    card.className='signal-card sell';
    _st('sig-action','▼ VENDER');
    _st('sig-reason',_buildReason(pred));
  }
  _st('sig-conf', pred.conf+'%');
  _sw('sig-fill-g', pred.probG); _sw('sig-fill-r', pred.probR);
  _st('sig-bar-g', pred.probG+'%'); _st('sig-bar-r', pred.probR+'%');
  // Badges
  var divTag=$('div-tag');
  if (divTag) divTag.style.display = pred.divergence?'inline-block':'none';
  var sprTag=$('spread-warn-tag');
  if (sprTag) sprTag.style.display = pred.spreadHigh?'inline-block':'none';
}

function _buildReason(pred) {
  var parts=[];
  var sent=window._sentiment;
  if (sent) parts.push((sent.dir==='G'?'Alcista':'Bajista')+' '+sent.bull+'/'+sent.bear);
  var seq=candles.slice(-CFG.patternLen).map(function(c){return c.color;}).join('');
  var mem=aiMemory[seq];
  if (mem && mem.total>=3) parts.push('Patrón x'+mem.total);
  var lastC = candles.length ? candles[candles.length-1] : null;
  if (lastC && lastC.str >= 7.0) parts.push('Fuerza '+lastC.str.toFixed(1));
  var sess=window._session;
  if (sess && sess.overlap) parts.push('Overlap '+sess.name);
  if (_payoutPct && _payoutPct < 75) parts.push('Payout bajo '+_payoutPct+'%');
  return parts.join(' · ') || 'Calculando…';
}

function _renderSentiment() {
  var s=window._sentiment; if(!s) return;
  var sec=$('sent-section');
  if(sec) sec.className='sent-section '+(s.dir==='G'?'bull':'bear');
  _sw('sent-fill', s.bull);
  _st('sent-lbl', (s.dir==='G'?'▲ '+s.bull+'% alcista':'▼ '+s.bear+'% bajista'));
  _st('sent-score', (s.score>0?'+':'')+s.score);
  var sc=$('sent-score');
  if(sc) sc.className='sent-score '+(s.dir==='G'?'bull':'bear');
}

function _renderTPSL() {
  var t=window._tpsl, box=$('tpsl-box');
  if(!box) return;
  if(!t){ box.className='tpsl-box'; return; }
  box.className='tpsl-box active';
  var mx=Math.max(t.tp,t.sl)||1;
  _sw('tp-bar',Math.round(t.tp/mx*100)); _sw('sl-bar',Math.round(t.sl/mx*100));
  _st('tp-val','+'+( t.tp*10000).toFixed(1)+'p');
  _st('sl-val','-'+(t.sl*10000).toFixed(1)+'p');
  var rr=$('tpsl-rr');
  if(rr){
    var rrTxt = 'RR 1:'+t.rrRatio+(t.rrRatio>=1.5?' ✓':t.rrRatio>=1?' ~':' ⚠');
    if (_breakEven) rrTxt += '  ·  Min '+_breakEven+'%';
    rr.textContent = rrTxt;
    rr.style.color=t.rrRatio>=1.5?'var(--green)':t.rrRatio>=1?'var(--gold)':'var(--red)';
  }
}

function _renderOHLC() {
  var n=candles.length, box=$('ohlc-panel');
  if(!box||!n) return;
  var ck=candles[n-1];
  if(ck.high===null){ box.style.display='none'; return; }
  box.style.display='block';
  var range=ck.range||1;
  var isG=ck.color==='G';
  var body=$('cv-body');
  if(body){
    var bh=Math.round((ck.bodyRatio||.5)*34);
    var bt=Math.round(((1-(ck.bodyRatio||.5))/2)*34);
    body.style.cssText='position:absolute;left:0;width:10px;border-radius:2px;top:'+bt+'px;height:'+bh+'px;background:'+(isG?'var(--green2)':'var(--red2)')+';';
  }
  var allPx=priceHistory.slice(-20).filter(Boolean);
  var maxPx=allPx.length?Math.max.apply(null,allPx):ck.high;
  var minPx=allPx.length?Math.min.apply(null,allPx):ck.low;
  var span=maxPx-minPx||1;
  _sw('ohlc-h-bar',Math.round((ck.high-minPx)/span*100));
  _sw('ohlc-l-bar',Math.round((ck.low-minPx)/span*100));
  _st('ohlc-h-val',ck.high.toFixed(5));
  _st('ohlc-l-val',ck.low.toFixed(5));
  _st('ohlc-ticks', ck.ticks!==null?ck.ticks+'t':'–');
  _st('ohlc-speed', ck.tickSpeed!==null?ck.tickSpeed.toFixed(1)+'/s':'–');
  _st('ohlc-body',  Math.round((ck.bodyRatio||0)*100)+'%');
  var wt=$('ohlc-wick-tag');
  if(wt) wt.style.display=(ck.wickRatio||0)>0.6?'block':'none';

  // Desglose de fuerza continua
  var bd=ck.strBreakdown;
  if(bd) {
    var setBar=function(id,val,max){ var e=$(id); if(e) e.style.width=Math.round(Math.min(100,val/max*100))+'%'; };
    setBar('sf-body',  bd.body,  3.5);
    setBar('sf-ticks', bd.ticks, 2.5);
    setBar('sf-speed', bd.speed, 2.0);
    setBar('sf-wick',  Math.max(0,bd.wick), 1.2);
    setBar('sf-spread',bd.spread,0.8);
    _st('str-val', ck.str.toFixed(1));
  } else if (ck.str) {
    // Manual o historial — mostrar solo total
    _st('str-val', ck.str.toFixed(1));
  }
}

function _renderSpread() {
  var sf=window._spreadFactor, box=$('spread-panel');
  if(!box) return;
  if(!sf||sf.mult<=1){ box.style.display='none'; return; }
  box.style.display='flex'; /* spread stays flex */
  var el=$('spread-mult');
  if(el){
    el.textContent=sf.mult+'x';
    el.style.color=sf.high?'var(--red)':sf.warn?'var(--gold)':'var(--muted)';
  }
  var bar=$('spread-bar');
  if(bar) bar.style.width=Math.min(100,Math.round((sf.mult-1)*50))+'%';
  var tag=$('spread-tag');
  if(tag){
    tag.textContent=sf.high?'⚠ Spread alto':sf.warn?'Spread elevado':'Normal';
    tag.style.color=sf.high?'var(--red)':sf.warn?'var(--gold)':'var(--dim)';
  }
}

function _renderSession() {
  var box=$('session-panel');
  if(!box) return;
  // Calcular sesión actual si no hay una guardada
  var s = window._session;
  if (!s && typeof _calcSessionFactor === 'function') {
    s = _calcSessionFactor();
    window._session = s;
  }
  if (!s) return;
  var dot=$('sess-dot');
  if(dot) dot.style.background=s.color;
  _st('sess-name', s.name+(s.overlap?' · Overlap':''));
  var badge=$('sess-overlap');
  if(badge) badge.style.display=s.overlap?'inline-block':'none';
}

function _renderCorrelations() {
  var n=candles.length, box=$('corr-panel');
  if(!box||!n) return;
  var ck=candles[n-1];
  if(!ck.corr||!ck.corr.length){ box.innerHTML='<span style="font-size:.42em;color:var(--dim);">Sin datos multi-activo</span>'; return; }
  box.innerHTML=ck.corr.slice(0,4).map(function(c){
    var col=c.aligned?(c.color==='G'?'var(--green2)':'var(--red2)'):'var(--dim)';
    return '<span style="font-family:var(--mono);font-size:.44em;padding:2px 6px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);color:'+col+';">'+c.asset+'</span>';
  }).join('');
}

function _renderHistory() {
  var strip=$('candle-strip'), cnt=$('candle-count');
  if(!strip) return;
  if(cnt) cnt.textContent=candles.length;
  var show=candles.slice(-80);
  strip.innerHTML=show.map(function(c,i){
    var last=i===show.length-1;
    return '<div class="cv '+c.color.toLowerCase()+(last?' last':'')+'" data-s="'+c.str+'"></div>';
  }).join('');
}

function _renderAccuracy() {
  var acc=_calcAccuracy(), box=$('acc-box');
  if(!box) return;
  if(!acc) {
    var hBadge = candles.some(function(c){return c.fromHistory;}) ?
      ' <span style="font-size:.42em;padding:1px 5px;border-radius:6px;background:rgba(24,255,255,.08);border:1px solid rgba(24,255,255,.2);color:var(--cyan);">+hist</span>' : '';
    box.innerHTML='<span class="acc-empty">Sin datos</span>'+hBadge; return;
  }
  var col=acc.pct>=65?'var(--green)':acc.pct>=55?'var(--gold)':'var(--red)';
  box.innerHTML=
    '<div class="acc-main" style="color:'+col+'">'+acc.pct+'%</div>'+
    '<div class="acc-sub">'+acc.hits+'/'+acc.total+' · '+(acc.lastHit?'🔥':'❄')+acc.streak+'</div>'+
    (acc.hiPct!==null?'<div class="acc-hi">+65%: '+acc.hiPct+'%</div>':'')+
    (acc.dealTotal?'<div class="acc-hi">Deals: '+acc.dealPct+'% ('+acc.dealTotal+')</div>':'');
}

function _renderMemory() {
  _st('mem-count', Object.keys(aiMemory).length+' patrones');
}

// ════════════════════════════════════════════════════════════════
// BRIDGE — recepción directa via background.js → executeScript
// ════════════════════════════════════════════════════════════════
// INIT HISTORY — inicializar IA con velas históricas de PO
// ════════════════════════════════════════════════════════════════
function initHistory(historicCandles) {
  if (!Array.isArray(historicCandles) || historicCandles.length < 5) return;
  if (candles.length > 10) { console.log('[CMD·AI] Ya hay velas — historial ignorado'); return; }
  console.log('[CMD·AI] Inicializando con', historicCandles.length, 'velas históricas');
  historicCandles.forEach(function(hc) {
    candles.push({
      color:hc.color, str:hc.str||5.0, ts:hc.ts?hc.ts*1000:Date.now(),
      open:hc.open||null, high:hc.high||null, low:hc.low||null, close:hc.close||null,
      bodyRatio:hc.bodyRatio||null, wickRatio:hc.wickRatio||null,
      wickTop:null, wickBot:null, ticks:null, tickSpeed:null,
      spread:null, spreadMult:null, corr:null, session:null, fromHistory:true,
    });
    if (hc.close) priceHistory.push(hc.close);
    _learnPattern();
  });
  _predict(); render();
  console.log('[CMD·AI] Historia cargada —', candles.length, 'velas,', Object.keys(aiMemory).length, 'patrones');
}
window.initHistory = initHistory;

// ════════════════════════════════════════════════════════════════
// META — balance, opciones abiertas
// ════════════════════════════════════════════════════════════════
var _userBalance=null, _openOptionsCount=0, _openBuys=0, _openSells=0;

function receiveMeta(data) {
  if (!data) return;
  if (data.type==='balance') {
    _userBalance=data.value;
    var el=$('balance-val'); if(el) el.textContent='$'+data.value.toFixed(2);
  }
  if (data.type==='open_options') {
    _openOptionsCount=data.value||0; _openBuys=data.buys||0; _openSells=data.sells||0;
    var box=$('open-options-panel'); if(!box) return;
    box.style.display=_openOptionsCount?'flex':'none';
    var lbl=$('open-options-lbl'); if(lbl) lbl.textContent=_openOptionsCount+' abiertas';
    var b=$('open-buys'); if(b) b.textContent='▲ '+_openBuys;
    var s=$('open-sells'); if(s) s.textContent='▼ '+_openSells;
  }
  if (data.type==='payout') {
    _payoutPct = data.value;
    // Breakeven: % mínimo de aciertos para ser rentable
    // Con payout P%: necesitas ganar > 100/(100+P) de las veces
    _breakEven = parseFloat((100 / (100 + data.value)).toFixed(1));
    // Ajustar minConf: exigir conf mayor cuando el payout es bajo
    CFG.minConf = Math.max(50, Math.round(_breakEven * 100) + 3);
    _renderPayout();
    console.log('[CMD·AI] Payout:', data.value+'% | Breakeven:', _breakEven+'% | minConf:', CFG.minConf+'%');
  }
}
window.receiveMeta = receiveMeta;

function _renderPayout() {
  var box = $('payout-panel');
  if (!box) return;
  if (!_payoutPct) { box.style.display='flex'; _st('payout-val','–'); return; }
  box.style.display='flex';
  var col = _payoutPct>=85?'var(--green)':_payoutPct>=75?'var(--gold)':'var(--red)';
  var valEl=$('payout-val');
  if(valEl){ valEl.textContent=_payoutPct+'%'; valEl.style.color=col; }
  var beEl=$('breakeven-val');
  if(beEl) beEl.textContent='Min '+_breakEven+'%';
  var barEl=$('payout-bar');
  if(barEl){
    var pct=Math.max(5,Math.min(100,Math.round((_payoutPct-50)/48*100)));
    barEl.style.width=pct+'%';
    barEl.style.background=_payoutPct>=85?'var(--green2)':_payoutPct>=75?'var(--gold)':'var(--red2)';
  }
  var tagEl=$('payout-tag');
  if(tagEl){
    tagEl.textContent=_payoutPct>=85?'Bueno':_payoutPct>=75?'Normal':'Bajo';
    tagEl.style.color=col;
  }
}

// background.js llama quickAddCandle() directamente en este contexto
// No se usa localStorage — flujo limpio y sin dependencias
// ════════════════════════════════════════════════════════════════
var _autoMode = false;
var _lastCandleTs = 0;

function _updateBridgeDot(state) {
  var d=$('bridge-dot'), l=$('bridge-label');
  if(!d) return;
  if(state==='on')   { d.className='on';   if(l) l.textContent='LIVE';    }
  else if(state==='warn'){ d.className='warn'; if(l) l.textContent='…';   }
  else               { d.className='';     if(l) l.textContent='OFFLINE'; }
}

// quickAddCandle ya es window.quickAddCandle — background.js la llama directo
// Aquí solo envolvemos para actualizar el dot del bridge
var _origQuickAdd = window.quickAddCandle;
window.quickAddCandle = function(color, strength, ohlc, deal) {
  _lastCandleTs = Date.now();
  _updateBridgeDot('on');
  _origQuickAdd(color, strength, ohlc, deal);
};

window.toggleAutoMode = function() {
  _autoMode = !_autoMode;
  var btn=$('auto-btn');
  if(btn){ btn.textContent=_autoMode?'🟢 AUTO':'⚫ AUTO'; btn.className=_autoMode?'ctrl-btn on':'ctrl-btn'; }
  if(!_autoMode) _updateBridgeDot('off');
};

// Dot status — verifica cuándo fue la última vela recibida
setInterval(function() {
  var age = _lastCandleTs ? Date.now()-_lastCandleTs : Infinity;
  if      (age < 15000)  _updateBridgeDot('on');
  else if (age < 90000)  _updateBridgeDot('warn');
  else                   _updateBridgeDot('off');
}, 3000);

// ── localStorage polling fallback (por si background.js executeScript falla) ──
var _extLastTs = 0;
setInterval(function() {
  if (!_autoMode) return;
  try {
    var ts = parseInt(localStorage.getItem('cmd-candle-ts')||'0');
    if (ts <= _extLastTs) return;
    _extLastTs = ts;
    var raw = localStorage.getItem('cmd-candle');
    if (!raw) return;
    var d = JSON.parse(raw);
    if (!d.color || Date.now()-d.timestamp>8000) return;
    quickAddCandle(d.color, d.strength||5.0, d.ohlc||null, d.deal||null);
  } catch(e) {}
}, 500);

console.log('[CMD·AI] Engine v2.0 listo');
