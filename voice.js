// CMD·AI — Voice v2.0
// Narrador sincronizado con el nuevo sistema de señales
'use strict';

const Voice = (() => {
  const synth = window.speechSynthesis;
  let enabled        = false;
  let lastKey        = '';
  let bestVoice      = null;
  let voiceReady     = false;

  function loadVoice() {
    const all    = synth.getVoices();
    const pool   = all.filter(v => v.lang.startsWith('es'));
    const src    = pool.length > 0 ? pool : all;
    if (!src.length) return;
    const scored = src.map(v => {
      let s = 0;
      const n = v.name.toLowerCase();
      if (n.includes('neural'))    s += 100;
      if (n.includes('natural'))   s += 90;
      if (n.includes('premium'))   s += 80;
      if (n.includes('enhanced'))  s += 70;
      if (n.includes('wavenet'))   s += 85;
      if (n.includes('google'))    s += 30;
      if (n.includes('microsoft')) s += 20;
      ['paulina','mónica','laura','valentina','sofia','lucía','elena','sara',
       'maria','isabela','fernanda','andrea','carolina','diana'].forEach(nm => {
        if (n.includes(nm)) s += 50;
      });
      ['jorge','carlos','miguel','juan','pedro','antonio','diego','pablo'].forEach(nm => {
        if (n.includes(nm)) s -= 80;
      });
      if (v.lang === 'es-US') s += 12;
      if (v.lang === 'es-MX') s += 11;
      if (v.lang === 'es-CO') s += 10;
      return { voice: v, score: s };
    });
    scored.sort((a, b) => b.score - a.score);
    bestVoice  = scored[0]?.voice || null;
    voiceReady = true;
    if (bestVoice) console.log('🎙 Voz:', bestVoice.name, bestVoice.lang);
  }

  loadVoice();
  if (synth.onvoiceschanged !== undefined) synth.onvoiceschanged = loadVoice;
  setTimeout(loadVoice, 500);
  setTimeout(loadVoice, 1500);

  function say(text, interrupt = false) {
    if (!enabled || !text) return;
    if (interrupt) synth.cancel();
    if (!voiceReady) { setTimeout(() => say(text, interrupt), 600); return; }
    const utt   = new SpeechSynthesisUtterance(text);
    utt.voice   = bestVoice || null;
    utt.lang    = bestVoice?.lang || 'es-MX';
    utt.rate    = 0.82;
    utt.pitch   = 1.08;
    utt.volume  = 1.0;
    synth.speak(utt);
  }

  function buildMessage() {
    const card = document.getElementById('signal-card');
    if (!card) return null;
    const isBuy  = card.className.includes('buy');
    const isSell = card.className.includes('sell');
    const conf   = document.getElementById('sig-conf')?.textContent || '';
    const reason = document.getElementById('sig-reason')?.textContent || '';
    const sess   = document.getElementById('sess-name')?.textContent || '';

    if (isBuy) {
      return `Señal de compra. Confianza ${conf}. ${reason.includes('Fuerza') ? reason : ''}`;
    }
    if (isSell) {
      return `Señal de venta. Confianza ${conf}. ${reason.includes('Fuerza') ? reason : ''}`;
    }
    const reason2 = document.getElementById('sig-reason')?.textContent || '';
    if (reason2.includes('velas')) return `Acumulando datos. ${reason2}`;
    return 'Sin señal clara. Esperando condiciones.';
  }

  function currentKey() {
    const card = document.getElementById('signal-card');
    const conf = document.getElementById('sig-conf')?.textContent || '';
    return (card?.className || '') + '||' + conf;
  }

  function onUpdate() {
    if (!enabled) return;
    const key = currentKey();
    if (key === lastKey) return;
    lastKey = key;
    const card   = document.getElementById('signal-card');
    const isSig  = card?.className.includes('buy') || card?.className.includes('sell');
    const msg    = buildMessage();
    if (msg) say(msg, isSig);
  }

  function toggle() {
    enabled = !enabled;
    synth.cancel();
    lastKey = '';
    const btn = document.getElementById('voice-btn');
    if (btn) {
      btn.classList.toggle('on', enabled);
      btn.textContent = enabled ? '🔊' : '🔇';
    }
    if (enabled) {
      lastKey = currentKey();
      setTimeout(() => { const m = buildMessage(); if (m) say(m); }, 400);
    }
  }

  return { toggle, onUpdate };
})();

window.addEventListener('load', () => {
  if (typeof render === 'function') {
    const _orig = window.render;
    window.render = function() {
      _orig.apply(this, arguments);
      Voice.onUpdate();
    };
  }
});
