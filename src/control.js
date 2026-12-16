const $ = (id) => document.getElementById(id);
let config = {};
let stageOpen = false;
let stagePreviewDataUrl = '';
let queueState = { paused: false, current: null, items: [], recentCommentCount: 0, dropped: 0 };
let availableVoices = [];
let selectedVoiceProfileId = '';
let selectedGiftRuleIcon = '';
let pendingGiftRuleIcon = '';
let standbyTextTimer = null;
let tikLiveState = { serverRunning: false, connector: { state: 'disconnected', message: '尚未连接 TikLive 服务' }, session: {}, log: '' };
let tikTokLoginState = { loggedIn: false };
let lanStreamState = { running: false, addresses: [], log: '' };
let lanPairingState = { running: false, devices: [], httpPort: 18080, discoveryPort: 18081 };
let lanWebRTCState = { serverRunning: false, state: 'stopped', running: false };
let eventHistory = [];
let lanAudioVolumeTimer = null;
let lanAddressSignature = '';
let lastTikLiveLog = '';
let lastQueueItemsHtml = '';
let lastQueueCurrentHtml = '';
const voiceCategories = [
  { id: 'en-male', label: '英语男声' },
  { id: 'en-female', label: '英语女声' },
  { id: 'multi-male', label: '多语言男声' },
  { id: 'multi-female', label: '多语言女声' }
];

const rangeIds = ['fontSize','beamCount','fanAngle','beamWidth','glow','beamFog','beamSoft','scanSpeed','laserHold','textHold','fadeTime','textX','textY','originY','commentWindowSec','maxQueue','lightImageScale','lightImageBrightness','lightImageOpacity','lightImageX','lightImageY','fireworksOriginX','fireworksRiseHeight','fireworksCircleCount','fireworksCircleSize','fireworksBurstRadius','fireworksStrokeWidth'];
const outputFormat = {
  fontSize: v => `${v} 像素`, beamCount: v => `${v}`, fanAngle: v => `${v}°`, beamWidth: v => `${v}`,
  glow: v => `${v}%`, beamFog: v => `${v}%`, beamSoft: v => `${v}%`, scanSpeed: v => `${v} 毫秒/字`, laserHold: v => `${v} 秒`, textHold: v => `${v} 秒`,
  fadeTime: v => `${v} 秒`, textX: v => `${v}%`, textY: v => `${v}%`, originY: v => `${v}%`, commentWindowSec: v => `${v} 秒`, maxQueue: v => `${v} 条`,
  lightImageScale: v => `${v}%`, lightImageBrightness: v => `${v}%`, lightImageOpacity: v => `${v}%`, lightImageX: v => `${v}%`, lightImageY: v => `${v}%`,
  fireworksOriginX: v => `${v}%`, fireworksRiseHeight: v => `${v}%`, fireworksCircleCount: v => `${v} 个`, fireworksCircleSize: v => `${v}%`,
  fireworksBurstRadius: v => `${v}%`, fireworksStrokeWidth: v => `${v}`
};

const viewHeadings = {
  stage: ['控制中心 / 01', '舞台控制台', '集中管理舞台、互动与直播输出，独立窗口负责实时渲染。'],
  laser: ['控制中心 / 02', '激光与文字', '调整光束、颜色与文字动画，右侧预览同步生效。'],
  rules: ['控制中心 / 03', '互动规则', '为礼物与指定用户绑定舞台效果和播报音色。'],
  voice: ['控制中心 / 04', '语音播报', '选择播报音色与内容，送礼后自动播报。'],
  lan: ['控制中心 / 05', '手机局域网推流', '把独立舞台画面低延迟推送到手机接收端。']
};

function switchView(view) {
  const allowedViews = ['stage', 'laser', 'rules', 'voice', 'lan'];
  const nextView = allowedViews.includes(view) ? view : 'stage';
  document.querySelectorAll('.nav-item[data-view]').forEach(button => {
    const active = button.dataset.view === nextView;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-view-panel]').forEach(panel => {
    panel.hidden = panel.dataset.viewPanel !== nextView;
  });
  document.body.dataset.view = nextView;
  const heading = viewHeadings[nextView];
  if (heading) {
    const eyebrow = document.querySelector('.topbar-title .eyebrow');
    const title = document.querySelector('.topbar-title h1');
    const subtitle = document.querySelector('.topbar-title p');
    if (eyebrow) eyebrow.textContent = heading[0];
    if (title) title.textContent = heading[1];
    if (subtitle) subtitle.textContent = heading[2];
  }
  if (nextView === 'stage') updateLayoutEditor();
}

function applyPreviewMode(mode) {
  const nextMode = mode === 'editor' ? 'editor' : 'preview';
  document.querySelectorAll('#previewModeGroup button').forEach(button => {
    const selected = button.dataset.value === nextMode;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  $('stageLivePreviewWrap').hidden = nextMode !== 'preview';
  $('stageLayoutEditorPane').hidden = nextMode !== 'editor';
  const editorVideo = $('layoutBgVideo');
  if (editorVideo) {
    if (nextMode === 'editor') editorVideo.play?.().catch(() => {});
    else editorVideo.pause?.();
  }
  if (nextMode === 'editor') updateLayoutEditor();
}

function isVideoBackground(url) {
  return /\.(mp4|mov|m4v|webm|mkv)(\?|#|$)/i.test(String(url || ''));
}

function updateLayoutBackground() {
  const wrap = $('stageLayoutEditor');
  const video = $('layoutBgVideo');
  const image = $('layoutBgImage');
  if (!wrap || !video || !image) return;
  const url = config.backgroundMode === 'transparent' ? '' : String(config.backgroundUrl || '');
  if (!url) {
    video.pause?.();
    video.hidden = true;
    video.removeAttribute('src');
    image.hidden = true;
    image.removeAttribute('src');
    wrap.classList.remove('has-background');
    return;
  }
  wrap.classList.add('has-background');
  if (isVideoBackground(url)) {
    image.hidden = true;
    image.removeAttribute('src');
    if (video.getAttribute('src') !== url) {
      video.src = url;
      video.load();
    }
    video.hidden = false;
    if (!$('stageLayoutEditorPane').hidden) video.play?.().catch(() => {});
  } else {
    video.pause?.();
    video.hidden = true;
    video.removeAttribute('src');
    image.src = url;
    image.hidden = false;
  }
}

// 颜色模式行：customColorsRow 始终可见（自定义色板配置），scanColorsRow 只在扫描换色模式下显示。
function syncColorModeRows() {
  const scanRow = $('scanColorsRow');
  if (scanRow) {
    const inputs = [...scanRow.querySelectorAll('.scan-color')];
    const palette = Array.isArray(config.scanColors) ? config.scanColors : [];
    inputs.forEach((input, index) => {
      if (/^#[0-9a-f]{6}$/i.test(String(palette[index] || ''))) input.value = palette[index];
    });
    scanRow.hidden = config.colorMode !== 'scanCycle';
  }
}

function readScanColors() {
  return [...document.querySelectorAll('#scanColorsRow .scan-color')].map(input => input.value);
}

// ===== 可增删色板通用逻辑 =====
function initPalette(paletteListId, addBtnId, inputClass, defaultColors, configKey) {
  const list = document.getElementById(paletteListId);
  const addBtn = document.getElementById(addBtnId);
  if (!list) return [];
  const getColors = () => [...list.querySelectorAll('.' + inputClass)].map(i => i.value);
  const onInput = () => { window.laserAPI.updateConfig({ [configKey]: getColors() }); };
  const onDelete = (input) => {
    if (list.querySelectorAll('.' + inputClass).length <= 1) return toast('至少保留 1 个颜色', 'err');
    input.remove();
    onInput();
  };
  const addInput = (color) => {
    const input = document.createElement('input');
    input.type = 'color'; input.className = inputClass; input.value = color;
    input.title = '点击修改颜色 · hover 右上角 × 删除';
    input.addEventListener('input', onInput);
    input.addEventListener('contextmenu', e => { e.preventDefault(); onDelete(input); });
    // 点击时检测是否点到删除区（右上角 16×16 圆形按钮 hover× 出现）
    input.addEventListener('click', (e) => {
      const rect = input.getBoundingClientRect();
      const dx = e.clientX - rect.right + 10;
      const dy = e.clientY - rect.top + 2;
      if (Math.hypot(dx, dy) < 9) onDelete(input);
    });
    list.appendChild(input);
  };
  // 加号按钮
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      const last = list.querySelector('.' + inputClass + ':last-of-type');
      const next = last ? last.value : '#ffffff';
      addInput(next);
      onInput();
    });
  }
  // 初始化：读 config 或用默认
  const saved = configKey && Array.isArray(config[configKey]) && config[configKey].length
    ? config[configKey].filter(c => /^#[0-9a-f]{6}$/i.test(c))
    : defaultColors;
  list.innerHTML = '';
  saved.forEach(c => addInput(c));
  return { getColors, addInput, onDelete };
}

// ===== 色板初始化 —— 必须在 DOMContentLoaded 之后 =====
let customPaletteApi, scanPaletteApi, fwPaletteApi;
window._initPalettes = function() {
  customPaletteApi = initPalette('customPaletteList', 'customPaletteAdd', 'custom-color', ['#4de7ff','#a47cff'], 'customColors');
  scanPaletteApi = initPalette('scanPaletteList', 'scanPaletteAdd', 'scan-color', ['#54e7a1','#49cfff','#a47cff','#ff75c9','#ffd27b','#ff405d'], 'scanColors');
  fwPaletteApi = initPalette('fwColorList', 'fwColorAdd', 'fw-color', ['#ffd27b','#ff75c9','#a47cff'], 'fireworksColors');
};

function updateEditorLightImage() {
  const image = document.getElementById('editorLightImage');
  if (!image) return;
  const url = String(config.lightImageUrl || '');
  if (!url) {
    image.setAttribute('opacity', '0');
    return;
  }
  if (image.getAttribute('href') !== url) image.setAttribute('href', url);
  const scale = Math.max(10, Math.min(400, Number(config.lightImageScale ?? 100))) / 100;
  const width = 360 * .3 * scale;
  const cx = 360 * Number(config.lightImageX ?? 15) / 100;
  const cy = 640 * Number(config.lightImageY ?? 87) / 100;
  image.setAttribute('x', String(cx - width / 2));
  image.setAttribute('y', String(cy - width / 2));
  image.setAttribute('width', String(width));
  image.setAttribute('height', String(width));
  image.setAttribute('opacity', String(Math.max(.08, Math.min(1, Number(config.lightImageOpacity ?? 100) / 100))));
}

function applyLightPosition(x, y) {
  const px = Math.round(Math.max(0, Math.min(100, x)));
  const py = Math.round(Math.max(0, Math.min(100, y)));
  config.lightImageX = px;
  config.lightImageY = py;
  if ($('lightImageX')) $('lightImageX').value = px;
  if ($('lightImageXValue')) $('lightImageXValue').textContent = `${px}%`;
  if ($('lightImageY')) $('lightImageY').value = py;
  if ($('lightImageYValue')) $('lightImageYValue').textContent = `${py}%`;
  updateEditorLightImage();
  [$('stageLivePreviewWrap'), $('laserLivePreviewWrap')].filter(Boolean).forEach(container => {
    container.querySelectorAll('.idle-light').forEach(image => {
      image.style.left = `${px}%`;
      image.style.top = `${py}%`;
    });
  });
  window.laserAPI.updateConfig({ lightImageX: px, lightImageY: py }).then(next => { config = next; });
}

// 预览卡片里直接拖动激光机图片：只有按在图片范围内才进入拖动。
function bindLightDrag(container) {
  if (!container || container.dataset.lightDrag === '1') return;
  container.dataset.lightDrag = '1';
  let dragging = false;
  const boxIn = rect => {
    const scale = Math.max(10, Math.min(400, Number(config.lightImageScale ?? 100))) / 100;
    const size = rect.width * .3 * scale;
    const cx = rect.width * Number(config.lightImageX ?? 15) / 100;
    const cy = rect.height * Number(config.lightImageY ?? 87) / 100;
    return { left: cx - size / 2, top: cy - size / 2, size };
  };
  container.addEventListener('pointerdown', event => {
    if (!config.lightImageUrl) return;
    const rect = container.getBoundingClientRect();
    const box = boxIn(rect);
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const pad = Math.max(14, box.size * .3);
    const inside = px >= box.left - pad && px <= box.left + box.size + pad && py >= box.top - pad && py <= box.top + box.size + pad;
    if (!inside) return;
    event.preventDefault();
    dragging = true;
    container.classList.add('dragging-light');
    container.setPointerCapture?.(event.pointerId);
  });
  container.addEventListener('pointermove', event => {
    if (!dragging) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    applyLightPosition(
      (event.clientX - rect.left) / rect.width * 100,
      (event.clientY - rect.top) / rect.height * 100
    );
  });
  const finish = () => {
    if (!dragging) return;
    dragging = false;
    container.classList.remove('dragging-light');
  };
  container.addEventListener('pointerup', finish);
  container.addEventListener('pointercancel', finish);
}

// 舞台未启动时，预览区也显示背景与光源图片，避免一片空白。
function updateIdlePreview() {
  [$('stageLivePreviewWrap'), $('laserLivePreviewWrap')].filter(Boolean).forEach(container => {
    // 预览容器必须是定位元素，否则全屏铺开会盖住整个控制台。
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    bindLightDrag(container);
    let node = container.querySelector('.stage-idle-preview');
    if (!node) {
      node = document.createElement('div');
      node.className = 'stage-idle-preview';
      node.innerHTML = '<video class="idle-bg-video" muted loop playsinline hidden></video><img class="idle-bg-image" alt="" hidden><img class="idle-light" alt="" hidden>';
      container.insertBefore(node, container.firstChild);
    }
    node.hidden = stageOpen;
    container.classList.toggle('has-idle', !stageOpen);
    if (stageOpen) return;
    const video = node.querySelector('.idle-bg-video');
    const bgImage = node.querySelector('.idle-bg-image');
    const light = node.querySelector('.idle-light');
    const url = config.backgroundMode === 'transparent' ? '' : String(config.backgroundUrl || '');
    if (!url) {
      video.hidden = true;
      video.pause?.();
      bgImage.hidden = true;
    } else if (isVideoBackground(url)) {
      bgImage.hidden = true;
      if (video.getAttribute('src') !== url) {
        video.src = url;
        video.load();
      }
      video.hidden = false;
      video.play?.().catch(() => {});
    } else {
      video.hidden = true;
      bgImage.src = url;
      bgImage.hidden = false;
    }
    if (config.lightImageUrl) {
      light.src = config.lightImageUrl;
      light.hidden = false;
      const scale = Math.max(10, Math.min(400, Number(config.lightImageScale ?? 100))) / 100;
      light.style.left = `${Number(config.lightImageX ?? 15)}%`;
      light.style.top = `${Number(config.lightImageY ?? 87)}%`;
      light.style.width = `${30 * scale}%`;
      light.style.opacity = String(Math.max(0, Math.min(100, Number(config.lightImageOpacity ?? 100))) / 100);
    } else {
      light.hidden = true;
    }
    // 已经有背景/图片可以看时，不再显示“未启动”之类的说明文字。
    const hasContent = !bgImage.hidden || !video.hidden || !light.hidden;
    const placeholder = container.querySelector('.stage-preview-placeholder');
    if (placeholder) placeholder.style.display = hasContent ? 'none' : '';
  });
}

function updateStagePreview(dataUrl) {
  const nextDataUrl = typeof dataUrl === 'string' ? dataUrl : String(dataUrl?.dataUrl || '');
  const hasPreview = Boolean(nextDataUrl);
  stagePreviewDataUrl = nextDataUrl;
  [
    { image: $('stageLivePreview'), placeholder: $('stagePreviewPlaceholder'), badge: $('stageLiveBadge'), container: $('stageLivePreviewWrap') },
    { image: $('laserLivePreview'), placeholder: $('laserPreviewPlaceholder'), badge: $('laserLiveBadge'), container: $('laserLivePreviewWrap') }
  ].filter(item => item.image).forEach(({ image, placeholder, badge, container }) => {
    if (hasPreview) {
      if (image.getAttribute('src') !== nextDataUrl) image.src = nextDataUrl;
    } else {
      image.removeAttribute('src');
    }
    image.hidden = !hasPreview;
    placeholder.hidden = hasPreview;
    badge.hidden = !hasPreview;
    container.classList.toggle('is-live', hasPreview);
  });
}

function setStageState(value) {
  const wasOpen = stageOpen;
  stageOpen = value;
  $('stageStatus').textContent = value ? '独立舞台运行中' : '舞台未启动';
  $('stageStatus').previousElementSibling.style.background = value ? '#4bd9a5' : '#6d7890';
  const openStageLabel = $('openStage').querySelector('.button-label');
  if (openStageLabel) openStageLabel.textContent = value ? '聚焦独立舞台' : '启动独立舞台';
  if (!value || !wasOpen || !stagePreviewDataUrl) updateStagePreview('');
  const placeholderTitle = $('stagePreviewPlaceholder').querySelector('strong');
  const placeholderDetail = $('stagePreviewPlaceholder').querySelector('small');
  if (placeholderTitle) placeholderTitle.textContent = value ? '正在等待实时画面' : '独立舞台未启动';
  if (placeholderDetail) placeholderDetail.textContent = value ? '独立舞台已启动，等待接收渲染帧' : '启动后，这里将显示实时渲染画面';
  updateIdlePreview();
}

function applyConfigToControls() {
  for (const id of rangeIds) {
    if ($(id) && config[id] !== undefined) {
      $(id).value = config[id];
      $(`${id}Value`).textContent = outputFormat[id](config[id]);
    }
  }
  ['customColor','autoColorCycle','alwaysOnTop','standbyAlways','mergeGiftEvents','showGiftCount','replaceNameEmoji','autoSpeak','autoSpeakComments','backgroundAudioEnabled','lanSystemAudioEnabled','fireworksEnabled','fireworksSound','fireworksColor','fireworksStrokeColor','tikLiveSecondaryEnabled'].forEach(id => {
    if ($(id) && config[id] !== undefined) $(id).type === 'checkbox' ? $(id).checked = Boolean(config[id]) : $(id).value = config[id];
  });
  if ($('tikLiveSecondaryRoomInput') && !$('tikLiveSecondaryRoomInput').value.trim() && config.tikLiveSecondaryUsername) {
    $('tikLiveSecondaryRoomInput').value = `@${String(config.tikLiveSecondaryUsername).replace(/^@/, '')}`;
  }
  if ($('tikLiveSecondaryRoomInput')) $('tikLiveSecondaryRoomInput').disabled = !config.tikLiveSecondaryEnabled;
  document.querySelectorAll('#originGroup button').forEach(b => b.classList.toggle('selected', b.dataset.value === config.beamOrigin));
  document.querySelectorAll('#colorGroup button').forEach(b => b.classList.toggle('selected', b.dataset.value === config.colorMode));
  document.querySelectorAll('.radio-card').forEach(card => {
    const radio = card.querySelector('input');
    card.classList.toggle('selected', radio.value === config.backgroundMode);
    radio.checked = radio.value === config.backgroundMode;
  });
  $('backgroundName').textContent = config.backgroundName || '尚未选择背景视频';
  if ($('lightImageName')) $('lightImageName').textContent = config.lightImageName || '尚未选择光源图片';
  updateEditorLightImage();
  updateIdlePreview();
  syncColorModeRows();
  if ($('speechTextMode')) $('speechTextMode').value = config.speechTextMode || 'displayText';
  if ($('speechTemplate')) $('speechTemplate').value = config.speechTemplate || '{text}';
  if ($('giftThanksTemplate')) $('giftThanksTemplate').value = config.giftThanksTemplate || '感谢{user}送出的{gift}！';
  if ($('giftThanksEnabled')) $('giftThanksEnabled').checked = config.giftThanksEnabled !== false;
  if ($('ttsBroadcastText')) $('ttsBroadcastText').value = config.ttsBroadcastText || '';
  if ($('ttsBroadcastRandom')) $('ttsBroadcastRandom').value = config.ttsBroadcastRandom === false ? 'false' : 'true';
  if ($('ttsBroadcastIntervalMode')) $('ttsBroadcastIntervalMode').value = config.ttsBroadcastIntervalMode || 'fixed';
  if ($('ttsBroadcastIntervalSec')) $('ttsBroadcastIntervalSec').value = Number(config.ttsBroadcastIntervalSec ?? 30);
  if ($('ttsBroadcastMinSec')) $('ttsBroadcastMinSec').value = Number(config.ttsBroadcastMinSec ?? 10);
  if ($('ttsBroadcastMaxSec')) $('ttsBroadcastMaxSec').value = Number(config.ttsBroadcastMaxSec ?? 30);
  updateTtsBroadcastStatus();
  if ($('backgroundVolume')) { $('backgroundVolume').value = config.backgroundVolume ?? 22; $('backgroundVolumeValue').textContent = `${config.backgroundVolume ?? 22}%`; }
  if ($('lanPort')) $('lanPort').value = config.lanStreamPort ?? 8765;
  if ($('lanFps')) $('lanFps').value = String(config.lanStreamFps ?? 30);
  if ($('lanBitrate')) $('lanBitrate').value = String(config.lanStreamBitrateKbps ?? 8000);
  if ($('lanLatencyProfile')) $('lanLatencyProfile').value = String(config.lanLatencyProfile || 'balanced');
  if ($('lanEncoderMode')) $('lanEncoderMode').value = String(config.lanEncoderMode || 'auto');
  if ($('lanSystemAudioEnabled')) $('lanSystemAudioEnabled').checked = Boolean(config.lanSystemAudioEnabled);
  if ($('lanSystemAudioVolume')) { $('lanSystemAudioVolume').value = config.lanSystemAudioVolume ?? 80; $('lanSystemAudioVolumeValue').textContent = `${config.lanSystemAudioVolume ?? 80}%`; }
  renderVoiceManager();
  if ($('showUserAvatar')) $('showUserAvatar').checked = config.showUserAvatar !== false;
  if ($('eventHistoryEnabled')) $('eventHistoryEnabled').checked = config.eventHistoryEnabled !== false;
  renderInteractionRules();
  updateFireworksPositionPreview();
  if ($('standbyText')) $('standbyText').value = String(config.standbyText ?? '图匠 LIVE');
  if ($('bigGiftPriorityEnabled')) $('bigGiftPriorityEnabled').checked = config.bigGiftPriorityEnabled !== false;
  if ($('bigGiftThreshold')) $('bigGiftThreshold').value = Number(config.bigGiftThreshold ?? 500);
  const side = config.editorSelectedOrigin || 'left';
  const originX = side === 'right' ? Number(config.originRightX ?? 85) : Number(config.originLeftX ?? 15);
  $('originX').value = originX;
  $('originXValue').textContent = `${originX}%`;
  $('originY').value = Number(config.originY ?? 87);
  $('originYValue').textContent = `${config.originY ?? 87}%`;
  document.querySelectorAll('#originEditGroup button').forEach(b => b.classList.toggle('selected', b.dataset.value === side));
  updateLayoutBackground();
  updateLayoutEditor();
}

async function patch(key, value) {
  config = await window.laserAPI.updateConfig({ [key]: value });
  if (key === 'backgroundMode') updateLayoutBackground();
  updateLayoutEditor();
  // 注意：不再自动拉起独立舞台——用户手动点"启动独立舞台"才触发，避免调颜色/加色板时弹窗。
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
}

function renderQueue() {
  const list = $('queueList');
  const current = queueState.current;
  $('queueCount').textContent = `${queueState.items.length} 条等待`;
  $('queuePausedLabel').textContent = queueState.paused ? '队列已暂停' : '队列运行中';
  $('queuePause').textContent = queueState.paused ? '继续队列' : '暂停队列';
  const currentHtml = current
    ? `<div class="current-event"><span class="current-pulse"></span><div><b>正在播放：${escapeHtml(current.displayText)}</b><small>${escapeHtml(current.username || '')} · ${escapeHtml(current.giftName || '礼物')}</small></div></div>`
    : `<div class="current-event idle-current"><span class="current-pulse"></span><div><b>当前没有播放事件</b><small>等待下一位送礼用户</small></div></div>`;
  // 内容没变就不重写 DOM：弹幕洪水导致的高频重绘不会打断点击排队按钮或滚动。
  if (currentHtml !== lastQueueCurrentHtml) {
    lastQueueCurrentHtml = currentHtml;
    $('currentEvent').innerHTML = currentHtml;
  }
  const itemsHtml = queueState.items.length
    ? queueState.items.map((item, index) => `
      <div class="queue-item" data-id="${escapeHtml(item.id)}">
        <span class="queue-index">${index + 1}</span>
        <div class="queue-item-info"><b>${escapeHtml(item.displayText || item.username)}</b><small>${escapeHtml(item.username || '')} · ${escapeHtml(item.giftName || '礼物')}${item.giftCount > 1 ? ` ×${item.giftCount}` : ''}${item.priority ? '<span class="priority-flag">大礼物优先</span>' : ''}</small></div>
        <div class="queue-item-actions">
          <button type="button" data-action="up" title="上移" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-action="down" title="下移" ${index === queueState.items.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-action="remove" title="移除">×</button>
        </div>
      </div>`).join('')
    : '<div class="queue-empty"><span>≋</span><div><b>等待礼物事件</b><small>评论和送礼模拟事件会显示在这里</small></div></div>';
  if (itemsHtml !== lastQueueItemsHtml) {
    lastQueueItemsHtml = itemsHtml;
    const scrollTop = list.scrollTop;
    list.innerHTML = itemsHtml;
    list.scrollTop = scrollTop;
  }
  $('recentCommentCount').textContent = `${queueState.recentCommentCount || 0} 位用户有近期评论`;
  $('droppedCount').textContent = queueState.dropped ? `队列已满丢弃 ${queueState.dropped} 条` : '队列正常';
}


function profileOptions(selected = '') {
  const profiles = getVoiceProfiles().filter(voiceConfigured);
  return `<option value="">${selected ? '不绑定 / 自动路由' : '选择已配置音色'}</option>` + profiles.map(profile =>
    `<option value="${escapeHtml(profile.id)}" ${profile.id === selected ? 'selected' : ''}>${escapeHtml(profile.label)} · ${escapeHtml(profile.voiceName || profile.voiceId || '已配置')}</option>`
  ).join('');
}

function ruleIconSvg(iconId, className = '') {
  const icon = window.LiveLaserRuleIcons?.get(iconId);
  if (!icon) return '';
  return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">${icon.paths.map(d => `<path d="${d}"></path>`).join('')}</svg>`;
}

// 烟花位置预览条：光点位置就是光束起点和绽放中心的水平位置。
function updateFireworksPositionPreview(position) {
  const dot = $('fireworksPositionDot');
  if (!dot) return;
  const x = Math.max(0, Math.min(100, Number(position ?? config.fireworksOriginX ?? 50)));
  dot.style.left = `${x}%`;
  const colors = Array.isArray(config.fireworksColors) && config.fireworksColors.length ? config.fireworksColors : ['#ffd27b'];
  const color = String(colors[0]);
  dot.style.background = `linear-gradient(180deg, #ffffff, ${color})`;
  dot.style.boxShadow = `0 0 12px 2px ${color}88`;
}

function getCustomRuleIcons() {
  return Array.isArray(config.customRuleIcons)
    ? config.customRuleIcons.filter(icon => icon && /^custom:[a-z0-9]{4,32}$/.test(icon.id) && String(icon.dataUrl || '').startsWith('data:image/'))
    : [];
}

function findCustomRuleIcon(iconId) {
  return getCustomRuleIcons().find(icon => icon.id === iconId) || null;
}

// 统一输出图标标记：内置图标用 SVG，自定义图标用上传的图片。
function ruleIconMarkup(iconId, className = '') {
  const custom = findCustomRuleIcon(iconId);
  if (custom) return `<img class="${className} rule-icon-img" src="${custom.dataUrl}" alt="">`;
  return ruleIconSvg(iconId, className);
}

function ruleIconName(iconId) {
  const custom = findCustomRuleIcon(iconId);
  if (custom) return custom.name;
  return window.LiveLaserRuleIcons?.get(iconId)?.label || '';
}

function updateGiftRuleIconButton() {
  const preview = $('giftRuleIconPreview');
  const label = $('giftRuleIconLabel');
  const name = ruleIconName(selectedGiftRuleIcon);
  if (preview) preview.innerHTML = selectedGiftRuleIcon ? ruleIconMarkup(selectedGiftRuleIcon, 'rule-icon-svg') : '';
  if (label) label.textContent = name || '不使用图标';
}

function renderRuleIconGrid() {
  const grid = $('ruleIconGrid');
  if (!grid) return;
  const icons = window.LiveLaserRuleIcons?.icons || [];
  grid.innerHTML = icons.map(icon => `<button type="button" class="rule-icon-choice ${icon.id === pendingGiftRuleIcon ? 'selected' : ''}" data-icon-id="${icon.id}">${ruleIconSvg(icon.id, 'rule-icon-svg')}<span>${icon.label}</span></button>`).join('');
  const customGrid = $('ruleIconCustomGrid');
  if (customGrid) {
    const customs = getCustomRuleIcons();
    customGrid.innerHTML = customs.map(icon => `<div class="rule-icon-choice ${icon.id === pendingGiftRuleIcon ? 'selected' : ''}" data-icon-id="${icon.id}" role="button" tabindex="0"><img class="rule-icon-img" src="${icon.dataUrl}" alt=""><span>${escapeHtml(icon.name)}</span><button type="button" class="rule-icon-delete" data-icon-delete="${icon.id}" aria-label="删除图标">×</button></div>`).join('') +
      '<button type="button" class="rule-icon-choice rule-icon-upload" id="ruleIconUpload"><b>＋</b><span>上传图标</span></button>';
  }
  if ($('ruleIconHint')) $('ruleIconHint').textContent = `当前：${ruleIconName(pendingGiftRuleIcon) || '不使用图标'}`;
}

// 上传图标统一缩放到 128×128 PNG，存成 data URL，避免本地文件路径导致画面被污染。
function prepareCustomRuleIcon(file) {
  return new Promise((resolve, reject) => {
    if (!file || file.size > 3 * 1024 * 1024) { resolve(''); return; }
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl.startsWith('data:image/')) { resolve(''); return; }
      const image = new Image();
      image.onerror = reject;
      image.onload = () => {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext('2d');
        const width = image.naturalWidth || image.width || size;
        const height = image.naturalHeight || image.height || size;
        const scale = Math.min(size / width, size / height);
        const drawW = Math.max(1, width * scale);
        const drawH = Math.max(1, height * scale);
        context.drawImage(image, (size - drawW) / 2, (size - drawH) / 2, drawW, drawH);
        resolve(canvas.toDataURL('image/png'));
      };
      image.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function deleteCustomRuleIcon(iconId) {
  const next = getCustomRuleIcons().filter(icon => icon.id !== iconId);
  config = await window.laserAPI.updateConfig({ customRuleIcons: next });
  if (selectedGiftRuleIcon === iconId) {
    selectedGiftRuleIcon = '';
    updateGiftRuleIconButton();
  }
  if (pendingGiftRuleIcon === iconId) pendingGiftRuleIcon = '';
  renderRuleIconGrid();
}

function openRuleIconPicker() {
  pendingGiftRuleIcon = selectedGiftRuleIcon;
  renderRuleIconGrid();
  if ($('ruleIconOverlay')) $('ruleIconOverlay').hidden = false;
}

function closeRuleIconPicker() {
  if ($('ruleIconOverlay')) $('ruleIconOverlay').hidden = true;
}

function renderInteractionRules() {
  if (!$('giftRuleList')) return;
  const giftRules = Array.isArray(config.giftEffectRules) ? config.giftEffectRules : [];
  const userRules = Array.isArray(config.userVoiceBindings) ? config.userVoiceBindings : [];
  const giftVoice = $('giftRuleVoice');
  const userVoice = $('userRuleVoice');
  const oldGiftValue = giftVoice.value;
  const oldUserValue = userVoice.value;
  giftVoice.innerHTML = profileOptions();
  userVoice.innerHTML = `<option value="">选择已配置音色</option>` + getVoiceProfiles().filter(voiceConfigured).map(profile =>
    `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.label)} · ${escapeHtml(profile.voiceName || profile.voiceId || '已配置')}</option>`
  ).join('');
  giftVoice.value = oldGiftValue;
  userVoice.value = oldUserValue;
  const ruleCountText = `<div class="rule-list-title">已添加 ${giftRules.length} 条规则${giftRules.length ? '（可继续添加）' : ''}</div>`;
  $('giftRuleList').innerHTML = ruleCountText + (giftRules.length ? giftRules.map((rule, index) => {
    const profile = getVoiceProfiles().find(item => item.id === rule.voiceProfileId);
    const effectNames = { standard:'标准', rainbow:'七彩', dual:'双侧汇聚', burst:'强力爆发', gold:'香槟金', pink:'玫瑰粉', calm:'柔和' };
    const iconMarkup = rule.iconId ? ruleIconMarkup(rule.iconId, 'rule-icon-inline') : '';
    const iconLabel = rule.iconId ? ruleIconName(rule.iconId) : '';
    const min = Math.max(0, Number(rule.diamondMin) || 0);
    const max = Math.max(0, Number(rule.diamondMax) || 0);
    const priceText = min && max ? `${min}–${max} 钻` : min ? `≥${min} 钻` : max ? `≤${max} 钻` : '';
    const holdText = rule.holdSeconds === null || rule.holdSeconds === undefined ? '停留跟随全局' : `停留 ${rule.holdSeconds} 秒`;
    const blinkText = Number(rule.blinkSeconds) > 0 ? `闪动 ${rule.blinkSeconds} 秒` : '';
    const title = rule.giftName || rule.giftId || (priceText ? '价格区间规则' : '礼物');
    const meta = [priceText, effectNames[rule.effectPreset] || '标准', iconLabel ? `图标 ${iconLabel}` : '', holdText, blinkText, profile?.label || '自动语言路由'].filter(Boolean).join(' · ');
    return `<div class="rule-row"><div><b>${iconMarkup}${escapeHtml(title)}</b><small>${escapeHtml(meta)}</small></div><button type="button" data-rule-kind="gift" data-rule-index="${index}" aria-label="删除礼物规则">删除</button></div>`;
  }).join('') : '<div class="rule-empty">尚未添加规则。可以按价格区间或礼物名称添加多条，未命中的礼物使用全局舞台效果。</div>');
  $('userRuleList').innerHTML = userRules.length ? userRules.map((rule, index) => {
    const profile = getVoiceProfiles().find(item => item.id === rule.profileId);
    const typeNames = { userId:'用户 ID', uniqueId:'TikTok 用户名', username:'显示昵称' };
    return `<div class="rule-row"><div><b>${escapeHtml(rule.key)}</b><small>${typeNames[rule.keyType] || '用户标识'} · ${escapeHtml(profile?.label || rule.profileId)}</small></div><button type="button" data-rule-kind="user" data-rule-index="${index}" aria-label="删除用户音色绑定">删除</button></div>`;
  }).join('') : '<div class="rule-empty">尚未绑定用户专属音色。未绑定用户使用自动语言路由。</div>';
}

function safeHistoryAvatar(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && /(^|\.)tiktokcdn(?:-[a-z0-9]+)?\.com$/i.test(url.hostname) ? url.href : '';
  } catch { return ''; }
}

function renderEventHistory(items = eventHistory) {
  if (!$('eventHistoryList')) return;
  const rows = Array.isArray(items) ? items.slice(-100).reverse() : [];
  $('historyCount').textContent = `${rows.length} 条记录`;
  if (!rows.length) {
    $('eventHistoryList').innerHTML = '<div class="rule-empty">暂无直播事件记录。连接直播间或发送模拟事件后会显示在这里。</div>';
    return;
  }
  $('eventHistoryList').innerHTML = rows.map(item => {
    const avatar = safeHistoryAvatar(item.avatarUrl);
    const type = item.type === 'gift' ? '送礼' : '评论';
    const detail = item.type === 'gift'
      ? `${item.giftName || '礼物'}${Number(item.giftCount) > 1 ? ` ×${Number(item.giftCount)}` : ''}${Number(item.diamondCount) ? ` · ${Number(item.diamondCount)}钻` : ''}`
      : (item.comment || '评论');
    const time = Number(item.createdAt) ? new Date(Number(item.createdAt)).toLocaleTimeString() : '--:--:--';
    return `<div class="history-row"><div class="history-avatar">${avatar ? `<img src="${escapeHtml(avatar)}" alt="" loading="lazy">` : escapeHtml(String(item.username || 'G').slice(0,1).toUpperCase())}</div><div class="history-info"><b>${escapeHtml(item.username || '访客')} <i class="history-type ${item.type === 'gift' ? 'gift' : 'comment'}">${type}</i></b><small>${escapeHtml(detail)}</small></div><time>${escapeHtml(time)}</time></div>`;
  }).join('');
}

async function refreshEventHistory() {
  try {
    eventHistory = await window.laserAPI.getEventHistory();
    renderEventHistory();
  } catch (error) {
    $('eventHistoryList').textContent = `读取历史记录失败：${error.message}`;
  }
}

function renderTikTokLoginState(state = {}) {
  tikTokLoginState = { ...tikTokLoginState, ...state };
  const loggedIn = Boolean(tikTokLoginState.loggedIn);
  if (!$('tikTokLoginBadge')) return;
  $('tikTokLoginBadge').textContent = loggedIn ? '已登录' : '未登录（可选）';
  $('tikTokLoginBadge').dataset.loggedIn = String(loggedIn);
  $('tikTokLoginStatus').textContent = loggedIn
    ? '已登录（可选）· 监控数据不依赖登录'
    : '未登录 · 可直接连接直播间，登录仅为可选账号操作';
  $('tikTokLoginButton').textContent = loggedIn ? '重新扫码登录' : '扫码登录';
  $('tikTokLogoutButton').hidden = !loggedIn;
}

function formatLiveMetric(value) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString() : '—';
}

function renderTikLiveState(state = {}) {
  tikLiveState = {
    ...tikLiveState,
    ...state,
    connector: { ...(tikLiveState.connector || {}), ...(state.connector || {}) },
    session: { ...(tikLiveState.session || {}), ...(state.session || {}) }
  };
  const connector = tikLiveState.connector || {};
  const stats = connector.stats || {};
  const session = tikLiveState.session || {};
  const stateLabels = { connected: '直播中', connecting: '连接中', waiting: '等待开播', disconnected: '未连接', error: '连接异常' };
  const connected = connector.state === 'connected';
  const connecting = connector.state === 'connecting';
  const waiting = connector.state === 'waiting';

  // 观察者/数据推送停止时给出提示：超过 90 秒没有新状态就不再假装数据是实时的。
  const statusAgeSec = tikLiveState.connectorUpdatedAt ? Math.floor((Date.now() - Number(tikLiveState.connectorUpdatedAt)) / 1000) : 0;
  const staleSuffix = connected && statusAgeSec >= 90 ? ` · 数据已 ${statusAgeSec} 秒未更新` : '';
  const activeSlotLabel = tikLiveState.activeSlot === 'secondary' ? '副直播间 · ' : '';
  $('tikLiveStatus').textContent = `${activeSlotLabel}${stateLabels[connector.state] || '未连接'}${connector.message ? ` · ${connector.message}` : ''}${!connected && Number(connector.reconnectAttempt || 0) > 0 ? `（第 ${connector.reconnectAttempt} 次自动重试）` : ''}${staleSuffix}`;
  $('tikLiveStatus').dataset.state = connector.state || 'disconnected';

  $('tikLiveTitle').textContent = connector.title || '尚未获取直播信息';
  $('tikLiveOwner').textContent = connector.owner?.nickname
    ? `${connector.owner.nickname}${connector.owner.uniqueId ? ` · @${connector.owner.uniqueId}` : ''}`
    : (connector.username ? `主播 @${connector.username}` : '等待连接');

  $('tikLiveViewers').textContent = formatLiveMetric(stats.viewers);
  $('tikLivePeakViewers').textContent = formatLiveMetric(stats.peakViewers);
  $('tikLiveLikes').textContent = formatLiveMetric(stats.likes);
  $('tikLiveDiamonds').textContent = formatLiveMetric(stats.diamonds);
  $('tikLiveFollows').textContent = formatLiveMetric(stats.follows);
  $('tikLiveShares').textContent = formatLiveMetric(stats.shares);
  $('tikLiveJoins').textContent = formatLiveMetric(stats.joins);
  $('tikLiveChats').textContent = formatLiveMetric(stats.chats);

  $('tikLiveGiftCount').textContent = String(Number(session.gifts) || 0);
  $('tikLiveCommentCount').textContent = String(Number(session.comments) || 0);
  const eventLabels = { gift: '礼物', gift_event: '礼物', comment: '评论', chat: '评论', like: '点赞', follow: '关注', share: '分享', subscribe: '订阅' };
  const lastEventLabel = eventLabels[String(session.lastEventType || '').toLowerCase()] || '事件';
  const sessionStartedAt = Number(session.startedAt || 0);
  const monitoredMinutes = sessionStartedAt ? Math.max(0, Math.floor((Date.now() - sessionStartedAt) / 60000)) : 0;
  $('tikLiveLastEvent').textContent = session.lastEventAt
    ? `${new Date(Number(session.lastEventAt)).toLocaleTimeString()} · 最近${lastEventLabel}${sessionStartedAt ? ` · 已监控 ${monitoredMinutes} 分钟` : ''}`
    : '等待事件';

  const cover = $('tikLiveCover');
  const coverWrap = $('tikLiveCoverWrap');
  if (cover && coverWrap) {
    // 优先显示主播头像；没有头像时退回直播封面。
    const portraitUrl = String(connector.owner?.avatarUrl || connector.coverUrl || '');
    if (portraitUrl) {
      cover.src = portraitUrl;
      cover.alt = connector.owner?.nickname ? `${connector.owner.nickname} 的头像` : '直播间头像';
      cover.hidden = false;
      coverWrap.classList.add('has-cover');
    } else {
      cover.hidden = true;
      cover.removeAttribute('src');
      coverWrap.classList.remove('has-cover');
    }
  }

  const roomInput = $('tikLiveRoomInput');
  // 副直播间接管时不要把副主播回填进主直播间输入框。
  if (roomInput && tikLiveState.activeSlot !== 'secondary' && connector.username && !roomInput.value.trim()) {
    roomInput.value = `@${connector.username}`;
  }

  // 自动重试期间保持按钮可用，用户可以直接「立即重试」，不必先断开监控。
  const retrying = !connected && Number(connector.reconnectAttempt || 0) > 0;
  $('tikLiveConnectRoom').disabled = connecting && !retrying;
  $('tikLiveConnectRoom').textContent = connected || waiting ? '重新连接' : (retrying ? '立即重试' : (connecting ? '连接中…' : '连接直播间'));

  const secondaryState = tikLiveState.secondary || {};
  const secondaryConnector = secondaryState.connector || {};
  const secondaryWatching = Boolean(secondaryState.watchUsername)
    || ['connected', 'connecting', 'waiting'].includes(String(secondaryConnector.state || ''));
  $('tikLiveDisconnectRoom').disabled = !(connected || connecting || waiting) && !secondaryWatching;
  const secondaryStatus = $('tikLiveSecondaryStatus');
  if (secondaryStatus) {
    const secondaryEnabled = Boolean(config.tikLiveSecondaryEnabled);
    const stateLabel = stateLabels[secondaryConnector.state] || '未连接';
    const secondaryMessage = String(secondaryConnector.message || '').trim();
    const hasCustomMessage = secondaryMessage && secondaryMessage !== '尚未连接 TikLive 服务' && secondaryMessage !== 'TikLive 连接已断开';
    secondaryStatus.dataset.state = secondaryConnector.state || 'disconnected';
    secondaryStatus.textContent = !secondaryEnabled
      ? '副直播间未启用。'
      : secondaryWatching
        ? `${stateLabel} · ${secondaryConnector.username ? `@${secondaryConnector.username}` : '未指定主播'}${secondaryMessage ? ` · ${secondaryMessage}` : ''}`
        : (hasCustomMessage ? secondaryMessage : '副直播间已启用：主直播间未开播或未连上时会自动启动。');
  }

  const log = String(tikLiveState.serverLog || tikLiveState.log || '').trim();
  const logNode = $('tikLiveLog');
  if (logNode && log !== lastTikLiveLog) {
    // 只有日志真的变化时才重写，避免定时重绘把用户正在查看的位置顶到底部。
    const atBottom = logNode.scrollTop + logNode.clientHeight >= logNode.scrollHeight - 8;
    lastTikLiveLog = log;
    logNode.textContent = log || '连接日志将在这里显示。';
    if (atBottom) logNode.scrollTop = logNode.scrollHeight;
  }
}

function renderLanStreamState(state = {}) {
  lanStreamState = { ...lanStreamState, ...state };
  const running = Boolean(lanStreamState.running);
  const captureState = lanStreamState.captureState || 'stopped';
  const fullyReady = running && captureState === 'recording';
  $('lanBadge').textContent = fullyReady ? '正在推流' : (running || captureState === 'starting' ? '正在启动' : '未推流');
  $('lanBadge').dataset.running = String(fullyReady);
  $('lanStatus').textContent = fullyReady
    ? `运行中 · ${lanStreamState.latencyProfileLabel || '均衡'} · ${lanStreamState.videoEncoder || 'H.264'} · ${lanStreamState.fps || 30} 帧/秒 · ${lanStreamState.bitrateKbps || 8000} 千比特/秒 · ${lanStreamState.systemAudioEnabled ? '视频 + 电脑系统声音' : '仅视频'}`
    : (captureState === 'starting' || running ? '服务已启动 · 正在等待舞台采集确认…' : (lanStreamState.lastError ? `异常：${lanStreamState.lastError}` : '尚未启动'));
  $('lanBytes').textContent = `${(Number(lanStreamState.bytesIn || 0) / (1024 * 1024)).toFixed(1)} 兆字节`;
  $('lanChunks').textContent = String(lanStreamState.chunkCount || 0);
  if ($('lanEncoder')) $('lanEncoder').textContent = lanStreamState.videoEncoder || '—';
  if ($('lanSegmentProfile')) $('lanSegmentProfile').textContent = lanStreamState.segmentDuration ? `${lanStreamState.segmentDuration}s / ${lanStreamState.playlistSize || 0}段` : '—';
  $('lanFlow').textContent = lanStreamState.backpressured ? '编码器缓冲中' : `${lanStreamState.droppedChunks || 0} 丢块`;
  const meter = lanStreamState.audioMeter || {};
  if ($('lanAudioMeterLabel')) $('lanAudioMeterLabel').textContent = !meter.active ? '未启用' : (Number(meter.percent) > 2 ? `有声音 · ${meter.percent}%` : '已连接 · 等待声音');
  if ($('lanAudioMeterBar')) $('lanAudioMeterBar').style.width = `${Math.max(0, Math.min(100, Number(meter.percent) || 0))}%`;
  $('lanHostAddress').value = lanStreamState.hostAddress || '';
  $('lanPlaylistUrl').value = lanStreamState.playlistUrl || '';
  if ($('lanDiagnosticsUrl')) $('lanDiagnosticsUrl').value = lanStreamState.diagnosticsUrl || '';
  if ($('lanPort') && (running || document.activeElement !== $('lanPort'))) $('lanPort').value = String(lanStreamState.port || 8765);
  if ($('lanFps') && (running || document.activeElement !== $('lanFps'))) $('lanFps').value = String(lanStreamState.fps || 30);
  if ($('lanBitrate') && (running || document.activeElement !== $('lanBitrate'))) $('lanBitrate').value = String(lanStreamState.bitrateKbps || 8000);
  if ($('lanSystemAudioEnabled') && (running || document.activeElement !== $('lanSystemAudioEnabled'))) $('lanSystemAudioEnabled').checked = Boolean(lanStreamState.systemAudioEnabled ?? config.lanSystemAudioEnabled);
  if ($('lanSystemAudioVolume') && (running || document.activeElement !== $('lanSystemAudioVolume'))) { const volume = Number(lanStreamState.systemAudioVolume ?? config.lanSystemAudioVolume ?? 80); $('lanSystemAudioVolume').value = volume; $('lanSystemAudioVolumeValue').textContent = `${volume}%`; }
  const addressSelect = $('lanAddressSelect');
  if (addressSelect) {
    const addresses = Array.isArray(lanStreamState.addresses) ? lanStreamState.addresses : [];
    const selected = lanStreamState.selectedAddress || config.lanStreamAddress || '';
    // 只在地址列表真正变化时重建下拉，避免定时刷新打断用户选择。
    const signature = addresses.map(item => `${item.address}|${item.name}`).join(',');
    if (signature !== lanAddressSignature) {
      lanAddressSignature = signature;
      addressSelect.innerHTML = `<option value="">自动选择可用局域网地址</option>` + addresses.map(item => `<option value="${escapeHtml(item.address)}">${escapeHtml(item.name)} · ${escapeHtml(item.address)}</option>`).join('');
    }
    addressSelect.value = selected;
  }
  $('lanQr').hidden = !lanStreamState.qrDataUrl;
  $('lanQrPlaceholder').hidden = Boolean(lanStreamState.qrDataUrl);
  if (lanStreamState.qrDataUrl) $('lanQr').src = lanStreamState.qrDataUrl;
  const addresses = Array.isArray(lanStreamState.addresses) ? lanStreamState.addresses : [];
  const addressText = addresses.length ? addresses.map(item => `${item.name}: ${item.address}`).join(' · ') : '未检测到私有 IPv4 网卡；请确认电脑已连接无线网络 / 以太网。';
  const stageText = lanStreamState.stageReady ? '独立舞台就绪' : '独立舞台未就绪';
  const recentLog = String(lanStreamState.log || '').trim();
  $('lanLog').textContent = `${stageText}
${addressText}${recentLog ? `
${recentLog}` : ''}`;
  $('lanStart').disabled = running || Boolean(lanWebRTCState.serverRunning);
  $('lanStop').disabled = !running;
  $('lanPort').disabled = running;
  $('lanFps').disabled = running;
  $('lanBitrate').disabled = running;
  if ($('lanLatencyProfile')) $('lanLatencyProfile').disabled = running;
  if ($('lanEncoderMode')) $('lanEncoderMode').disabled = running;
  $('lanSystemAudioEnabled').disabled = running;
  $('lanSystemAudioVolume').disabled = running ? !(captureState === 'recording' && Boolean(lanStreamState.systemAudioEnabled)) : !Boolean($('lanSystemAudioEnabled').checked);
}

function renderLanPairingState(state = {}) {
  lanPairingState = { ...lanPairingState, ...state };
  const running = Boolean(lanPairingState.running);
  if ($('lanPairingBadge')) {
    $('lanPairingBadge').textContent = running ? '已启动' : '未启动';
    $('lanPairingBadge').classList.toggle('tag-live', running);
  }
  if ($('lanPairingStatus')) $('lanPairingStatus').textContent = running ? `HTTP ${lanPairingState.httpPort} · UDP ${lanPairingState.discoveryPort}` : '未启动';
  if ($('lanPairingStart')) $('lanPairingStart').disabled = running;
  if ($('lanPairingStop')) $('lanPairingStop').disabled = !running;
  if ($('lanPairingPort') && document.activeElement !== $('lanPairingPort')) $('lanPairingPort').value = Number(lanPairingState.httpPort) || 18080;
  if ($('lanPairingDiscoveryPort') && document.activeElement !== $('lanPairingDiscoveryPort')) $('lanPairingDiscoveryPort').value = Number(lanPairingState.discoveryPort) || 18081;
  // 运行中不允许改端口：服务不会热重载，改了只会让界面显示与实际不一致。
  if ($('lanPairingPort')) $('lanPairingPort').disabled = running;
  if ($('lanPairingDiscoveryPort')) $('lanPairingDiscoveryPort').disabled = running;
  const list = $('lanPairingDevices');
  if (!list) return;
  const devices = Array.isArray(lanPairingState.devices) ? lanPairingState.devices : [];
  if (!devices.length) {
    list.innerHTML = '<p class="queue-note">还没有登记设备。打开手机南风素材页查看设备 ID，然后在上方添加。</p>';
    return;
  }
  list.innerHTML = devices.map(device => {
    const online = Boolean(device.online);
    const streaming = Boolean(device.streaming);
    const preparing = Boolean(device.preparing);
    const stateLabel = streaming ? '推流中' : preparing ? '准备中' : online ? (device.state === 'buffering' ? '缓冲中' : device.state === 'playing' ? '播放中' : '在线') : '离线';
    const stateClass = streaming ? 'streaming' : online ? 'online' : '';
    const title = device.note || device.name || `设备 ${device.id}`;
    const canStart = running && online && !streaming && !preparing;
    return `<div class="lan-device-row"><div class="lan-device-main"><b>${escapeHtml(title)}</b><small>ID ${escapeHtml(device.id)}${device.ip ? ` · ${escapeHtml(device.ip)}` : ''}${device.pos ? ` · 播放 ${Number(device.pos) || 0} 秒` : ''}</small></div><span class="lan-device-state ${stateClass}">${stateLabel}</span><div class="lan-device-actions">${canStart ? `<button type="button" class="btn btn-primary btn-mini" data-pairing-action="start" data-device-id="${escapeHtml(device.id)}">开始推流</button>` : ''}${streaming || preparing ? `<button type="button" class="btn btn-soft btn-mini" data-pairing-action="stop" data-device-id="${escapeHtml(device.id)}">停止</button>` : ''}<button type="button" class="btn btn-outline btn-mini" data-pairing-action="remove" data-device-id="${escapeHtml(device.id)}">删除</button></div></div>`;
  }).join('');
}

function renderLanWebRTCState(state = {}) {
  lanWebRTCState = { ...lanWebRTCState, ...state };
  const running = Boolean(lanWebRTCState.serverRunning || lanWebRTCState.running);
  $('webrtcBadge').textContent = running ? (lanWebRTCState.mediaConnected ? '画面已连通' : (lanWebRTCState.phoneSignalingConnected || lanWebRTCState.phoneConnected) ? '手机已配对' : '等待连接') : '未启动';
  $('webrtcBadge').dataset.running = String(Boolean(lanWebRTCState.mediaConnected));
  const statusParts = [];
  if (lanWebRTCState.lastError) statusParts.push(`错误：${lanWebRTCState.lastError}`);
  else if (lanWebRTCState.mediaConnected) statusParts.push('WebRTC 媒体连接已建立，手机正在接收实时画面。');
  else if (lanWebRTCState.phoneSignalingConnected || lanWebRTCState.phoneConnected) statusParts.push('手机已完成信令配对，正在建立媒体连接…');
  else if (running) statusParts.push('信令服务已启动，等待手机端 TJRealtimeBridge 加入。');
  else statusParts.push('尚未启动。HLS 兼容模式仍可独立使用。');
  if (lanWebRTCState.connectionState) statusParts.push(`PeerConnection：${lanWebRTCState.connectionState}`);
  if (lanWebRTCState.iceState) statusParts.push(`ICE：${lanWebRTCState.iceState}`);
  if (lanWebRTCState.audioEnabled) statusParts.push(`PCM 音频包：${lanWebRTCState.audioPackets || 0} · 丢弃：${lanWebRTCState.audioDropped || 0}`);
  $('webrtcStatus').textContent = statusParts.join(' · ');
  $('webrtcHost').value = lanWebRTCState.host ? `${lanWebRTCState.host}:${lanWebRTCState.port || 8766}` : '';
  $('webrtcRoom').value = lanWebRTCState.room || '';
  $('webrtcToken').value = lanWebRTCState.token || '';
  $('webrtcPort').value = String(lanWebRTCState.port || 8766);
  $('webrtcStart').disabled = running || Boolean(lanStreamState.running);
  $('webrtcStop').disabled = !running;
  $('webrtcPort').disabled = running;
}

const kokoroVoices = [
  { id:'am_adam', name:'Adam', category:'en-male', lang:'en-us', locale:'美国英语' },
  { id:'am_echo', name:'Echo', category:'en-male', lang:'en-us', locale:'美国英语' },
  { id:'am_eric', name:'Eric', category:'en-male', lang:'en-us', locale:'美国英语' },
  { id:'am_fenrir', name:'Fenrir', category:'en-male', lang:'en-us', locale:'美国英语' },
  { id:'am_liam', name:'Liam', category:'en-male', lang:'en-us', locale:'美国英语' },
  { id:'af_alloy', name:'Alloy', category:'en-female', lang:'en-us', locale:'美国英语' },
  { id:'af_aoede', name:'Aoede', category:'en-female', lang:'en-us', locale:'美国英语' },
  { id:'af_bella', name:'Bella', category:'en-female', lang:'en-us', locale:'美国英语' },
  { id:'af_jessica', name:'Jessica', category:'en-female', lang:'en-us', locale:'美国英语' },
  { id:'af_kore', name:'Kore', category:'en-female', lang:'en-us', locale:'美国英语' },
  { id:'zm_yunjian', name:'Yunjian', category:'multi-male', lang:'zh', locale:'普通话' },
  { id:'jm_kumo', name:'Kumo', category:'multi-male', lang:'ja', locale:'日语' },
  { id:'em_alex', name:'Alex', category:'multi-male', lang:'es', locale:'西班牙语' },
  { id:'hm_omega', name:'Omega', category:'multi-male', lang:'hi', locale:'印地语' },
  { id:'im_nicola', name:'Nicola', category:'multi-male', lang:'it', locale:'意大利语' },
  { id:'zf_xiaobei', name:'Xiaobei', category:'multi-female', lang:'zh', locale:'普通话' },
  { id:'jf_alpha', name:'Alpha', category:'multi-female', lang:'ja', locale:'日语' },
  { id:'ef_dora', name:'Dora', category:'multi-female', lang:'es', locale:'西班牙语' },
  { id:'hf_alpha', name:'Alpha', category:'multi-female', lang:'hi', locale:'印地语' },
  { id:'pf_dora', name:'Dora', category:'multi-female', lang:'pt-br', locale:'巴西葡萄牙语' }
];

function getVoiceProfiles() {
  return Array.isArray(config.voiceProfiles) ? config.voiceProfiles : [];
}

function getSelectedVoiceProfile() {
  const profiles = getVoiceProfiles();
  return profiles.find(profile => profile.id === selectedVoiceProfileId) ||
    profiles.find(profile => profile.id === config.activeVoiceProfileId) || profiles[0] || null;
}

function categoryLabel(categoryId) {
  return voiceCategories.find(item => item.id === categoryId)?.label || '语音包';
}

function voiceConfigured(profile) {
  return profile?.provider === 'system' ? Boolean(profile.voiceURI) : Boolean(profile?.voiceId);
}

function voiceIdentity(voice) {
  return voice.voiceURI || `${voice.name}|${voice.lang}`;
}

const speechRouteFields = [
  { id: 'routeVoiceEn', lang: 'en', label: '英语' },
  { id: 'routeVoiceZh', lang: 'zh', label: '普通话' },
  { id: 'routeVoiceJa', lang: 'ja', label: '日语' },
  { id: 'routeVoiceEs', lang: 'es', label: '西班牙语' },
  { id: 'routeVoiceHi', lang: 'hi', label: '印地语' },
  { id: 'routeVoiceIt', lang: 'it', label: '意大利语' },
  { id: 'routeVoicePt', lang: 'pt-br', label: '巴西葡萄牙语' }
];

function profileMatchesLanguage(profile, language) {
  const lang = String(profile?.lang || '').toLowerCase().replace('_', '-');
  if (language === 'en') return lang.startsWith('en');
  if (language === 'pt-br') return lang.startsWith('pt');
  return lang === language || lang.startsWith(`${language}-`);
}

function renderSpeechLanguageRoutes() {
  const map = config.speechLanguageVoiceMap || {};
  const profiles = getVoiceProfiles();
  for (const route of speechRouteFields) {
    const select = $(route.id);
    if (!select) continue;
    const matches = profiles.filter(profile => voiceConfigured(profile) && profileMatchesLanguage(profile, route.lang));
    const options = [`<option value="">按性别自动选择</option>`].concat(matches.map(profile =>
      `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.label)} · ${escapeHtml(profile.voiceName || profile.voiceId || '已绑定')}</option>`
    ));
    select.innerHTML = options.join('');
    select.value = map[route.lang] || '';
  }
}

async function refreshVoiceCacheStatus() {
  try {
    const status = await window.laserAPI.getVoiceCacheStatus();
    if (!status?.ok) throw new Error(status?.message || '无法读取缓存');
    const mb = (Number(status.bytes || 0) / (1024 * 1024)).toFixed(1);
    const maxMb = (Number(status.maxBytes || 0) / (1024 * 1024)).toFixed(0);
    $('voiceCacheStatus').textContent = `${status.count || 0} 条缓存 · ${mb} / ${maxMb} 兆字节`;
  } catch (error) {
    $('voiceCacheStatus').textContent = `缓存状态不可用：${error.message}`;
  }
}

function refreshSystemVoices() {
  if (!('speechSynthesis' in window)) {
    availableVoices = [];
    if ($('voiceStatus')) setVoiceStatus('当前环境不支持系统语音；本地智能语音引擎不受影响。', 'warning');
    renderVoiceManager();
    return;
  }
  availableVoices = window.speechSynthesis.getVoices() || [];
  renderVoiceManager();
}

function renderVoiceManager() {
  if (!$('voiceProfileSelect')) return;
  const profiles = getVoiceProfiles();
  if (!profiles.length) return;
  if (!selectedVoiceProfileId || !profiles.some(profile => profile.id === selectedVoiceProfileId)) {
    selectedVoiceProfileId = config.activeVoiceProfileId || profiles[0].id;
  }
  const active = profiles.find(profile => profile.id === selectedVoiceProfileId) || profiles[0];
  const groups = voiceCategories.map(category => {
    const rows = profiles.filter(profile => profile.category === category.id).sort((a,b) => a.slot - b.slot);
    const configured = rows.filter(voiceConfigured).length;
    return `<optgroup label="${category.label} · ${configured}/5 已配置">${rows.map(profile => `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.label)}${voiceConfigured(profile) ? ` — ${escapeHtml(profile.voiceName || profile.voiceId || '已绑定')}` : ' — 未配置'}</option>`).join('')}</optgroup>`;
  }).join('');
  $('voiceProfileSelect').innerHTML = groups;
  $('voiceProfileSelect').value = active.id;
  const configuredCount = profiles.filter(voiceConfigured).length;
  $('voiceCount').textContent = `已配置 ${configuredCount} / 20 个音色`;
  $('voiceSlotSummary').innerHTML = voiceCategories.map(category => {
    const rows = profiles.filter(profile => profile.category === category.id).sort((a,b) => a.slot - b.slot);
    const count = rows.filter(voiceConfigured).length;
    return `<div class="voice-slot-group"><b>${category.label}</b><span>${count}/5</span><div>${rows.map(profile => `<button type="button" class="voice-slot ${profile.id === active.id ? 'selected' : ''} ${voiceConfigured(profile) ? 'configured' : ''}" data-profile-id="${escapeHtml(profile.id)}" title="${escapeHtml(profile.voiceName || profile.voiceId || '尚未绑定声音')}"><b>${profile.slot}</b><span>${escapeHtml(profile.voiceName || profile.voiceId || '未配置')}</span></button>`).join('')}</div></div>`;
  }).join('');

  $('voiceEditorTitle').textContent = active.label;
  const isKokoro = (active.provider || 'kokoro') === 'kokoro';
  $('voiceEditorMeta').textContent = isKokoro
    ? (active.voiceId ? `Kokoro 音色 · ${active.voiceName || active.voiceId} · ${active.lang || ''}` : '尚未绑定智能音色')
    : (active.voiceName ? `系统语音 · ${active.voiceName} · ${active.lang || ''}` : '尚未绑定系统声音');
  $('voiceProfileLabel').value = active.label || `${categoryLabel(active.category)} · 音色 ${active.slot}`;
  $('voiceProviderSelect').value = isKokoro ? 'kokoro' : 'system';
  $('neuralVoiceRow').hidden = !isKokoro;
  $('systemVoiceRow').hidden = isKokoro;

  const usedKokoro = new Map();
  profiles.forEach(profile => {
    if (profile.provider !== 'system' && profile.voiceId && profile.id !== active.id) usedKokoro.set(profile.voiceId, profile.label);
  });
  const eligibleKokoro = kokoroVoices.filter(voice => voice.category === active.category);
  $('neuralVoiceSelect').innerHTML = `<option value="">选择智能独立音色…</option>` + eligibleKokoro.map(voice => {
    const owner = usedKokoro.get(voice.id);
    return `<option value="${voice.id}" ${owner ? 'disabled' : ''}>${escapeHtml(voice.name)} · ${escapeHtml(voice.locale)}${owner ? ` · 已分配给 ${escapeHtml(owner)}` : ''}</option>`;
  }).join('');
  $('neuralVoiceSelect').value = active.voiceId || '';
  const selectedNeural = kokoroVoices.find(voice => voice.id === active.voiceId);
  $('neuralVoiceLanguage').value = selectedNeural ? `${selectedNeural.locale} (${selectedNeural.lang})` : '未选择';

  const englishOnly = active.category.startsWith('en-');
  const eligible = availableVoices.filter(voice => !englishOnly || String(voice.lang || '').toLowerCase().startsWith('en'));
  const assigned = new Map();
  profiles.forEach(profile => {
    if (profile.provider === 'system' && profile.voiceURI && profile.id !== active.id) assigned.set(profile.voiceURI, profile.label);
  });
  const options = eligible.map(voice => {
    const identity = voiceIdentity(voice);
    const owner = assigned.get(identity);
    const label = `${voice.name} (${voice.lang || '未知'})${voice.localService ? ' · 本地' : ' · 网络'}`;
    return `<option value="${escapeHtml(identity)}" ${owner ? 'disabled' : ''}>${escapeHtml(label)}${owner ? ` · 已分配给 ${escapeHtml(owner)}` : ''}</option>`;
  }).join('');
  const savedMissing = active.voiceURI && !availableVoices.some(voice => voiceIdentity(voice) === active.voiceURI)
    ? `<option value="${escapeHtml(active.voiceURI)}">${escapeHtml(active.voiceName || '已保存声音')} · 当前系统不可用</option>` : '';
  $('systemVoiceSelect').innerHTML = `<option value="">选择一个不同的系统声音…</option>${savedMissing}${options}`;
  $('systemVoiceSelect').value = active.voiceURI || '';
  $('voicePitch').value = active.pitch ?? 1;
  $('voiceRate').value = active.rate ?? 1;
  $('voiceVolume').value = Math.round((active.volume ?? .92) * 100);
  $('voiceFusion').value = active.fusion ?? 35;
  $('voicePitchValue').textContent = Number(active.pitch ?? 1).toFixed(2);
  $('voiceRateValue').textContent = Number(active.rate ?? 1).toFixed(2);
  $('voiceVolumeValue').textContent = `${Math.round((active.volume ?? .92) * 100)}%`;
  $('voiceFusionValue').textContent = `${active.fusion ?? 35}%`;
  $('speechTextMode').value = config.speechTextMode || 'displayText';
  $('speechTemplate').value = config.speechTemplate || '{text}';
  $('speechLanguageMode').value = config.speechLanguageMode || 'auto';
  $('speechVoiceGender').value = config.speechVoiceGender || 'female';
  $('speechCacheEnabled').checked = config.speechCacheEnabled !== false;
  $('autoSpeak').checked = Boolean(config.autoSpeak);
  $('backgroundAudioEnabled').checked = Boolean(config.backgroundAudioEnabled);
  renderSpeechLanguageRoutes();
  $('backgroundVolume').value = config.backgroundVolume ?? 22;
  $('backgroundVolumeValue').textContent = `${config.backgroundVolume ?? 22}%`;
  renderInteractionRules();
  updateVoiceDefaultBadge();
}

function updateTtsBroadcastStatus(message = '') {
  const enabled = Boolean(config.ttsBroadcastEnabled);
  const count = String(config.ttsBroadcastText || '').split(/\r?\n/).filter(line => line.trim()).length;
  const badge = $('ttsBroadcastBadge');
  if (badge) {
    badge.textContent = enabled ? '播报中' : '未开启';
    badge.classList.toggle('tag-live', enabled);
  }
  const status = $('ttsBroadcastStatus');
  if (!status) return;
  if (message) { status.textContent = message; return; }
  status.textContent = enabled
    ? `正在使用默认音色按设置间隔播报，共 ${count} 条文字。`
    : (count ? `已保存 ${count} 条文字，点“开始播报”后生效。` : '未开启，填写文字后点“开始播报”。');
}

// 默认语音 = 当前音色 + 固定语言模式，保证所有播报共用同一套音色参数。
function updateVoiceDefaultBadge() {
  const active = getSelectedVoiceProfile();
  const isActive = Boolean(active && active.id === config.activeVoiceProfileId);
  const isFixed = (config.speechLanguageMode || 'auto') === 'fixed';
  const badge = $('voiceDefaultBadge');
  if (badge) badge.hidden = !(isActive && isFixed);
  const button = $('setDefaultVoice');
  if (button) button.textContent = isActive && isFixed ? '已是默认语音' : '设为默认语音';
}

async function saveVoiceProfile(patchValues) {
  const profiles = getVoiceProfiles().map(profile => ({ ...profile }));
  const index = profiles.findIndex(profile => profile.id === selectedVoiceProfileId);
  if (index < 0) return;
  profiles[index] = { ...profiles[index], ...patchValues };
  config = await window.laserAPI.updateConfig({ voiceProfiles: profiles, activeVoiceProfileId: selectedVoiceProfileId });
  renderVoiceManager();
}

function setVoiceStatus(message, state = 'info') {
  const node = $('voiceStatus');
  node.textContent = message;
  node.dataset.state = state;
}

async function refreshVoiceEngineStatus() {
  try {
    const status = await window.laserAPI.getVoiceEngineStatus();
    $('voiceEngineStatus').textContent = status.message || status.state;
    refreshVoiceCacheStatus();
    $('voiceEngineBadge').textContent = status.state === 'ready' ? '语音引擎就绪' : status.state === 'starting' ? '语音引擎启动中' : '语音引擎待安装';
    $('voiceEngineBadge').classList.toggle('tag-live', status.state === 'ready');
    if (status.state === 'ready') setVoiceStatus(`本地智能语音引擎已就绪：${status.voiceCount || 20} 个独立音色可用。`, 'ready');
    else if (status.state === 'error') setVoiceStatus(status.message, 'error');
    else if (status.state === 'not-installed') setVoiceStatus('内置语音引擎资源未就绪。请检查当前安装包是否为完整离线版。', 'warning');
    return status;
  } catch (error) {
    $('voiceEngineStatus').textContent = `检查失败：${error.message}`;
    return { state: 'error', message: error.message };
  }
}

function sendVoicePreview() {
  const profile = getSelectedVoiceProfile();
  if (!profile || !voiceConfigured(profile)) {
    setVoiceStatus('当前音色槽尚未绑定声音。请先选择一个未被其他槽占用的音色。', 'warning');
    return;
  }
  const text = $('voiceSampleText').value.trim();
  if (!text) {
    setVoiceStatus('请先输入试听文字。', 'warning');
    return;
  }
  window.laserAPI.speakCommand({ action: 'preview', profileId: profile.id, text });
  setVoiceStatus(`已将试听任务发送到独立舞台：${profile.label}`, 'info');
}

function setupVoiceManager() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.addEventListener?.('voiceschanged', refreshSystemVoices);
    window.speechSynthesis.onvoiceschanged = refreshSystemVoices;
    refreshSystemVoices();
  } else {
    availableVoices = [];
    renderVoiceManager();
  }
  refreshVoiceEngineStatus();
  refreshVoiceCacheStatus();
  $('refreshVoiceEngine').addEventListener('click', refreshVoiceEngineStatus);
  $('speechLanguageMode').addEventListener('change', event => patch('speechLanguageMode', event.target.value));
  $('speechVoiceGender').addEventListener('change', event => patch('speechVoiceGender', event.target.value));
  $('speechCacheEnabled').addEventListener('change', event => patch('speechCacheEnabled', event.target.checked));
  speechRouteFields.forEach(route => $(route.id).addEventListener('change', async event => {
    const nextMap = { ...(config.speechLanguageVoiceMap || {}), [route.lang]: event.target.value };
    config = await window.laserAPI.updateConfig({ speechLanguageVoiceMap: nextMap });
    setVoiceStatus(event.target.value ? `已将${route.label}固定到指定音色。` : `${route.label}恢复按性别自动选择。`, 'success');
    renderSpeechLanguageRoutes();
  }));
  $('clearVoiceCache').addEventListener('click', async () => {
    const result = await window.laserAPI.clearVoiceCache();
    if (result?.ok) {
      setVoiceStatus(`已清空 ${result.removed || 0} 个本地语音缓存文件。`, 'success');
      refreshVoiceCacheStatus();
    } else setVoiceStatus(result?.message || '清空语音缓存失败。', 'error');
  });
  $('installVoiceEngine').addEventListener('click', async () => {
    const result = await window.laserAPI.openVoiceEngineSetup();
    if (result?.ok) { setVoiceStatus(result.message || '正在启动安装包内置语音引擎…', result.state?.state === 'ready' ? 'ready' : 'info'); await refreshVoiceEngineStatus(); }
    else setVoiceStatus(result?.message || '内置语音引擎启动失败，请修复或重新安装软件。', 'error');
  });
  $('voiceProfileSelect').addEventListener('change', async () => {
    selectedVoiceProfileId = $('voiceProfileSelect').value;
    config = await window.laserAPI.updateConfig({ activeVoiceProfileId: selectedVoiceProfileId });
    renderVoiceManager();
  });
  $('voiceSlotSummary').addEventListener('click', async event => {
    const button = event.target.closest('button[data-profile-id]');
    if (!button) return;
    selectedVoiceProfileId = button.dataset.profileId;
    config = await window.laserAPI.updateConfig({ activeVoiceProfileId: selectedVoiceProfileId });
    renderVoiceManager();
  });
  $('refreshVoices').addEventListener('click', () => {
    refreshSystemVoices();
    refreshVoiceEngineStatus();
  });
  $('voiceProviderSelect').addEventListener('change', async () => {
    const provider = $('voiceProviderSelect').value;
    const active = getSelectedVoiceProfile();
    if (provider === 'kokoro') {
      const defaultVoice = kokoroVoices.find(voice => voice.category === active.category && !getVoiceProfiles().some(profile => profile.id !== active.id && profile.voiceId === voice.id));
      await saveVoiceProfile({ provider, voiceId: active.voiceId || defaultVoice?.id || '', voiceName: active.voiceName || defaultVoice?.name || '', lang: active.lang || defaultVoice?.lang || '' });
    } else {
      await saveVoiceProfile({ provider: 'system' });
    }
  });
  $('neuralVoiceSelect').addEventListener('change', async () => {
    const selected = $('neuralVoiceSelect').value;
    if (!selected) {
      await saveVoiceProfile({ voiceId: '', voiceName: '', lang: '' });
      return;
    }
    const duplicate = getVoiceProfiles().find(profile => profile.id !== selectedVoiceProfileId && profile.provider !== 'system' && profile.voiceId === selected);
    if (duplicate) {
      setVoiceStatus(`该智能音色已分配给“${duplicate.label}”，不能重复绑定。`, 'warning');
      renderVoiceManager();
      return;
    }
    const voice = kokoroVoices.find(item => item.id === selected);
    if (!voice) return;
    await saveVoiceProfile({ provider: 'kokoro', voiceId: voice.id, voiceName: voice.name, lang: voice.lang });
    setVoiceStatus(`已绑定独立智能音色 ${voice.name}（${voice.locale}）。试听与正式播报使用同一个音色。`, 'success');
  });
  $('systemVoiceSelect').addEventListener('change', async () => {
    const selected = $('systemVoiceSelect').value;
    const voice = availableVoices.find(item => voiceIdentity(item) === selected);
    if (!selected) {
      await saveVoiceProfile({ voiceURI: '', voiceName: '', lang: '' });
      return;
    }
    if (!voice) {
      setVoiceStatus('这个系统声音当前不可用，请重新选择。', 'warning');
      return;
    }
    const duplicate = getVoiceProfiles().find(profile => profile.id !== selectedVoiceProfileId && profile.provider === 'system' && profile.voiceURI === selected);
    if (duplicate) {
      setVoiceStatus(`该声音已分配给“${duplicate.label}”，不能重复绑定。`, 'warning');
      renderVoiceManager();
      return;
    }
    const active = getSelectedVoiceProfile();
    if (active.category.startsWith('en-') && !String(voice.lang || '').toLowerCase().startsWith('en')) {
      setVoiceStatus('英语分组只能绑定语言标记为 en-* 的系统声音。', 'warning');
      renderVoiceManager();
      return;
    }
    await saveVoiceProfile({ provider: 'system', voiceURI: selected, voiceName: voice.name, lang: voice.lang });
    setVoiceStatus(`已绑定系统声音 ${voice.name}。`, 'success');
  });
  $('voiceProfileLabel').addEventListener('change', async () => {
    const active = getSelectedVoiceProfile();
    await saveVoiceProfile({ label: $('voiceProfileLabel').value.trim() || `${categoryLabel(active.category)} · 音色 ${active.slot}` });
  });
  [['voicePitch','pitch',v=>Number(v)],['voiceRate','rate',v=>Number(v)],['voiceVolume','volume',v=>Number(v)/100],['voiceFusion','fusion',v=>Number(v)]].forEach(([id,key,convert]) => {
    $(id).addEventListener('input', () => {
      const value = convert($(id).value);
      const output = key === 'pitch' || key === 'rate' ? value.toFixed(2) : `${Math.round(key === 'volume' ? value * 100 : value)}%`;
      $(`${id}Value`).textContent = output;
    });
    $(id).addEventListener('change', async () => saveVoiceProfile({ [key]: convert($(id).value) }));
  });
  $('previewVoice').addEventListener('click', sendVoicePreview);
  $('stopVoice').addEventListener('click', () => window.laserAPI.stopSpeech());
  $('setDefaultVoice').addEventListener('click', async () => {
    const active = getSelectedVoiceProfile();
    if (!active) return;
    if (!voiceConfigured(active)) {
      setVoiceStatus('请先为该音色选择独立音色，再设为默认语音。', 'warning');
      return;
    }
    config = await window.laserAPI.updateConfig({ activeVoiceProfileId: active.id, speechLanguageMode: 'fixed' });
    setVoiceStatus(`已将「${active.label}」设为默认语音，所有播报固定使用该音色。`, 'ready');
    renderVoiceManager();
  });
  $('deleteVoice').addEventListener('click', async () => {
    const active = getSelectedVoiceProfile();
    if (!active) return;
    await saveVoiceProfile({ voiceURI: '', voiceId: '', voiceName: '', lang: '' });
    setVoiceStatus(`已清空“${active.label}”的音色绑定；内置模型文件不受影响，该槽位可重新选择其他声音。`, 'success');
  });
  $('autoSpeak').addEventListener('change', async event => {
    await patch('autoSpeak', event.target.checked);
    setVoiceStatus(event.target.checked ? '自动播报已开启。系统将按评论语言、音色性别和语言路由表选择声音。' : '自动播报已关闭。', 'info');
  });
  $('speechTextMode').addEventListener('change', event => patch('speechTextMode', event.target.value));
  $('speechTemplate').addEventListener('change', event => patch('speechTemplate', event.target.value));
  $('giftThanksTemplate').addEventListener('change', event => patch('giftThanksTemplate', event.target.value.slice(0, 180)));
  $('giftThanksEnabled').addEventListener('change', event => patch('giftThanksEnabled', event.target.checked));
  $('ttsBroadcastText').addEventListener('change', async event => {
    config = await window.laserAPI.updateConfig({ ttsBroadcastText: event.target.value.slice(0, 4000) });
    updateTtsBroadcastStatus();
  });
  $('ttsBroadcastRandom').addEventListener('change', event => patch('ttsBroadcastRandom', event.target.value === 'true'));
  $('ttsBroadcastIntervalMode').addEventListener('change', event => patch('ttsBroadcastIntervalMode', event.target.value));
  ['ttsBroadcastIntervalSec', 'ttsBroadcastMinSec', 'ttsBroadcastMaxSec'].forEach(id => {
    $(id).addEventListener('change', event => patch(id, Math.max(1, Math.floor(Number(event.target.value) || 1))));
  });
  $('ttsBroadcastStart').addEventListener('click', async () => {
    const count = String(config.ttsBroadcastText || '').split(/\r?\n/).filter(line => line.trim()).length;
    if (!count) { updateTtsBroadcastStatus('请先填写至少一行播报文字。'); return; }
    config = await window.laserAPI.updateConfig({ ttsBroadcastEnabled: true });
    updateTtsBroadcastStatus();
  });
  $('ttsBroadcastStop').addEventListener('click', async () => {
    config = await window.laserAPI.updateConfig({ ttsBroadcastEnabled: false });
    updateTtsBroadcastStatus();
  });
  $('backgroundAudioEnabled').addEventListener('change', event => patch('backgroundAudioEnabled', event.target.checked));
  $('backgroundVolume').addEventListener('input', event => {
    $('backgroundVolumeValue').textContent = `${event.target.value}%`;
    patch('backgroundVolume', Number(event.target.value));
  });
  setInterval(() => { refreshVoiceEngineStatus(); refreshVoiceCacheStatus(); }, 20000);
}

function updateLayoutEditor() {
  const svg = $('layoutSvg');
  if (!svg) return;
  const tx = Number(config.textX ?? 50) / 100 * 360;
  const ty = Number(config.textY ?? 43) / 100 * 640;
  const side = config.editorSelectedOrigin || 'left';
  const oxPct = side === 'right' ? Number(config.originRightX ?? 85) : Number(config.originLeftX ?? 15);
  const ox = oxPct / 100 * 360;
  const oy = Number(config.originY ?? 87) / 100 * 640;
  const target = $('editorTextTarget');
  target.setAttribute('transform', `translate(${tx - 180} ${ty - 274})`);
  updateEditorTextPlaceholder();
  const source = $('editorSource');
  source.setAttribute('transform', `translate(${ox - 54} ${oy - 557})`);
  $('editorSource').querySelector('text').textContent = side === 'right' ? '右侧光源' : '左侧光源';
  const rayEndY = ty - Math.max(14, Number(config.fontSize || 76) * 2 / 3) * .31;
  const rayPaths = [
    `M ${ox} ${oy} Q ${(ox + tx) / 2 - 24} ${(oy + ty) / 2 - 30} ${tx} ${rayEndY}`,
    `M ${ox} ${oy} Q ${(ox + tx) / 2} ${(oy + ty) / 2 - 52} ${tx + 12} ${rayEndY}`,
    `M ${ox} ${oy} Q ${(ox + tx) / 2 + 24} ${(oy + ty) / 2 - 16} ${tx - 12} ${rayEndY}`
  ];
  ['editorRayA','editorRayB','editorRayC'].forEach((id, i) => $(id).setAttribute('d', rayPaths[i]));
  $('editorTextX').textContent = `${Math.round(tx / 360 * 100)}%`;
  $('editorTextY').textContent = `${Math.round(ty / 640 * 100)}%`;
  $('editorOriginX').textContent = `${Math.round(ox / 360 * 100)}%`;
  $('editorOriginY').textContent = `${Math.round(oy / 640 * 100)}%`;
}

// 布局编辑器里的占位文字按舞台实际字号绘制，直接看出打印大小。
// 舞台用 textY 作为文字基线（baseline），编辑器锚点也按基线对齐，避免上下偏差。
// 舞台画布 540 宽、编辑器 360 宽，所以字号按 2/3 换算。
function updateEditorTextPlaceholder() {
  const sample = $('editorTextSample');
  const frame = $('editorTextFrame');
  const hint = $('editorTextHint');
  const dot = $('editorTextDot');
  if (!sample || !frame || !hint || !dot) return;
  const stageFontSize = Math.max(18, Number(config.fontSize || 76));
  const previewFontSize = Math.max(14, stageFontSize * 2 / 3);
  // 编辑器占位文字与舞台待机文字保持一致；留空时用「文字预览」便于继续定位。
  const placeholderText = String(config.standbyText ?? '').trim() || '文字预览';
  if (sample.textContent !== placeholderText) sample.textContent = placeholderText;
  sample.setAttribute('font-size', previewFontSize.toFixed(1));
  sample.setAttribute('y', '274');
  let box = null;
  try { box = sample.getBBox(); } catch { box = null; }
  // 舞台页未显示时测量结果为 0，等切回该页会重新计算。
  if (!box || !box.width) return;
  const width = Math.min(336, box.width + 32);
  const height = box.height + 20;
  const top = box.y - 10;
  frame.setAttribute('x', (180 - width / 2).toFixed(1));
  frame.setAttribute('y', top.toFixed(1));
  frame.setAttribute('width', width.toFixed(1));
  frame.setAttribute('height', height.toFixed(1));
  dot.setAttribute('cy', top.toFixed(1));
  // 说明文字默认放在框下方，靠近画布底部时移到框上方，避免被裁掉。
  let hintY = top + height + 24;
  if (hintY > 630) hintY = Math.max(20, top - 14);
  hint.setAttribute('y', hintY.toFixed(1));
  hint.textContent = `实际打印大小 ${Math.round(stageFontSize)}px · 拖动调整`;
}

function setupLayoutEditor() {
  const svg = $('layoutSvg');
  const editor = $('stageLayoutEditor');
  let drag = null;
  const pointFromEvent = (event) => {
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) return { x: 180, y: 320 };
    const p = point.matrixTransform(matrix.inverse());
    return { x: Math.max(0, Math.min(360, p.x)), y: Math.max(0, Math.min(640, p.y)) };
  };
  const begin = (kind, event) => {
    event.preventDefault();
    drag = kind;
    const capture = kind === 'text' ? $('editorTextTarget') : (kind === 'light' ? $('editorLightImage') : $('editorSource'));
    capture.setPointerCapture?.(event.pointerId);
    move(event);
  };
  const move = (event) => {
    if (!drag) return;
    const p = pointFromEvent(event);
    if (drag === 'text') {
      const x = Math.round(Math.max(15, Math.min(85, p.x / 360 * 100)));
      const y = Math.round(Math.max(18, Math.min(72, p.y / 640 * 100)));
      config.textX = x; config.textY = y;
      $('textX').value = x; $('textY').value = y;
      $('textXValue').textContent = `${x}%`; $('textYValue').textContent = `${y}%`;
      window.laserAPI.updateConfig({ textX: x, textY: y }).then(next => { config = next; updateLayoutEditor(); });
    } else if (drag === 'light') {
      applyLightPosition(p.x / 360 * 100, p.y / 640 * 100);
    } else {
      const side = config.editorSelectedOrigin || 'left';
      const key = side === 'right' ? 'originRightX' : 'originLeftX';
      const x = Math.round(Math.max(0, Math.min(100, p.x / 360 * 100)));
      const y = Math.round(Math.max(55, Math.min(100, p.y / 640 * 100)));
      config[key] = x; config.originY = y;
      $('originX').value = x; $('originXValue').textContent = `${x}%`;
      $('originY').value = y; $('originYValue').textContent = `${y}%`;
      window.laserAPI.updateConfig({ [key]: x, originY: y }).then(next => { config = next; updateLayoutEditor(); });
    }
    updateLayoutEditor();
  };
  $('editorTextTarget').addEventListener('pointerdown', e => begin('text', e));
  $('editorSource').addEventListener('pointerdown', e => begin('source', e));
  $('editorLightImage')?.addEventListener('pointerdown', e => begin('light', e));
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', () => { drag = null; });
  svg.addEventListener('pointercancel', () => { drag = null; });
  document.querySelectorAll('#originEditGroup button').forEach(button => button.addEventListener('click', async () => {
    config = await window.laserAPI.updateConfig({ editorSelectedOrigin: button.dataset.value });
    applyConfigToControls();
  }));
  $('originX').addEventListener('input', async () => {
    const side = config.editorSelectedOrigin || 'left';
    const key = side === 'right' ? 'originRightX' : 'originLeftX';
    const value = Number($('originX').value);
    $('originXValue').textContent = `${value}%`;
    await patch(key, value);
  });
}

async function init() {
  config = await window.laserAPI.getConfig();
  window._initPalettes();  // ⚠️ 必须在 config 赋值 + DOM ready 之后
  applyConfigToControls();
  document.querySelectorAll('.nav-item[data-view]').forEach(button => {
    button.addEventListener('click', () => switchView(button.dataset.view));
  });
  document.querySelectorAll('#previewModeGroup button').forEach(button => {
    button.addEventListener('click', () => applyPreviewMode(button.dataset.value));
  });
  window.laserAPI.onStagePreview?.(updateStagePreview);
  switchView('stage');
  applyPreviewMode('preview');
  window.laserAPI.onStageState(setStageState);
  window.laserAPI.onQueueState(state => { queueState = state; renderQueue(); });
  window.laserAPI.onVoiceStatus(status => { if (status?.message) setVoiceStatus(status.message, status.state || 'info'); });
  window.laserAPI.onTikTokLoginState(state => {
    renderTikTokLoginState(state);
    if (state?.timedOut) {
      $('tikLiveHint').textContent = '登录窗口超过 10 分钟未完成扫码，已停止自动检测；可直接关闭窗口，或重新点「扫码登录」。';
      return;
    }
    if (state?.loggedIn) {
      $('tikLiveHint').textContent = '已登录（可选）。填写直播间 ID 后点击「连接直播间」；监控数据不依赖登录。';
      $('tikLiveRoomInput').focus();
    }
  });
  window.laserAPI.onTikLiveState(state => renderTikLiveState(state));
  window.laserAPI.onLanStreamState(state => renderLanStreamState(state));
  window.laserAPI.onLanPairingState(state => renderLanPairingState(state));
  window.laserAPI.onLanWebRTCState(state => renderLanWebRTCState(state));
  window.laserAPI.onLanAudioMeter(meter => {
    if ($('lanAudioMeterLabel')) $('lanAudioMeterLabel').textContent = !meter?.active ? '未启用' : (Number(meter.percent) > 2 ? `有声音 · ${meter.percent}%` : '已连接 · 等待声音');
    if ($('lanAudioMeterBar')) $('lanAudioMeterBar').style.width = `${Math.max(0, Math.min(100, Number(meter?.percent) || 0))}%`;
  });
  window.laserAPI.onLanAudioVolume(({ volume } = {}) => {
    if (Number.isFinite(Number(volume))) {
      $('lanSystemAudioVolume').value = Number(volume);
      $('lanSystemAudioVolumeValue').textContent = `${Number(volume)}%`;
    }
  });
  window.laserAPI.onEventHistory(items => { eventHistory = Array.isArray(items) ? items : []; renderEventHistory(); });
  await refreshEventHistory();
  const liveState = await window.laserAPI.getTikLiveState();
  renderTikLiveState(liveState || {});
  const loginState = await window.laserAPI.getTikTokLoginState();
  renderTikTokLoginState(loginState || {});
  const lanState = await window.laserAPI.getLanStreamState();
  renderLanStreamState(lanState || {});
  renderLanPairingState(await window.laserAPI.getLanPairingState());
  renderLanWebRTCState(await window.laserAPI.getLanWebRTCState());
  $('tikLiveRoomInput').value = config.tikLiveUsername ? `@${String(config.tikLiveUsername).replace(/^@/, '')}` : '';
  $('tikLiveSecondaryEnabled').addEventListener('change', async event => {
    $('tikLiveSecondaryRoomInput').disabled = !event.target.checked;
    await patch('tikLiveSecondaryEnabled', event.target.checked);
    renderTikLiveState({});
  });
  $('tikLiveSecondaryRoomInput').addEventListener('change', () => {
    patch('tikLiveSecondaryUsername', $('tikLiveSecondaryRoomInput').value.trim().replace(/^@/, ''));
  });
  setStageState(false);
  renderQueue();
  setupLayoutEditor();
  setupVoiceManager();
  setupReleaseUi();

  setInterval(async () => {
    // 推流过程中定时拉取状态，让码率、分块、丢块等指标持续更新。
    if (!lanStreamState.running || document.hidden) return;
    try { renderLanStreamState(await window.laserAPI.getLanStreamState()); } catch { /* 主进程忙碌时忽略本次刷新 */ }
  }, 2000);

  setInterval(() => {
    // 直播间状态只在推送时更新，这里定时重绘让「N 秒未更新」能随时间变化。
    if (document.hidden || !tikLiveState.connectorUpdatedAt) return;
    renderTikLiveState({});
  }, 5000);

  $('openStage').addEventListener('click', () => window.laserAPI.openStage());
  $('closeStage').addEventListener('click', () => window.laserAPI.closeStage());

  $('tikTokLoginButton').addEventListener('click', async () => {
    $('tikTokLoginButton').disabled = true;
    const result = await window.laserAPI.openTikTokLogin();
    $('tikTokLoginButton').disabled = false;
    if (result?.loggedIn) {
      $('tikLiveHint').textContent = '当前账号已登录；如需更换账号，请先点「退出登录」。';
      return;
    }
    $('tikLiveHint').textContent = result?.ok
      ? '已打开 TikTok 登录页（可选）：登录成功后窗口自动关闭，不登录也可直接连接直播间。'
      : (result?.message || '无法打开登录窗口。');
  });
  $('tikTokLogoutButton').addEventListener('click', async () => {
    const result = await window.laserAPI.logoutTikTok();
    renderTikTokLoginState(result?.state || { loggedIn: false });
    const monitoring = Boolean(tikLiveState.connector?.username) && tikLiveState.connector?.state !== 'disconnected';
    $('tikLiveHint').textContent = monitoring
      ? '已退出登录；监控基于公开直播数据，当前监控不受影响。'
      : '已退出登录。';
  });
  $('tikLiveConnectRoom').addEventListener('click', async () => {
    const room = $('tikLiveRoomInput').value.trim();
    if (!room) {
      $('tikLiveHint').textContent = '请先填写直播间 ID 或主播用户名。';
      $('tikLiveRoomInput').focus();
      return;
    }
    const secondaryRoom = $('tikLiveSecondaryEnabled').checked ? $('tikLiveSecondaryRoomInput').value.trim() : '';
    if ($('tikLiveSecondaryEnabled').checked && !secondaryRoom) {
      $('tikLiveHint').textContent = '已勾选启用副直播间，请填写副直播间 ID，或取消勾选。';
      $('tikLiveSecondaryRoomInput').focus();
      return;
    }
    $('tikLiveConnectRoom').disabled = true;
    $('tikLiveHint').textContent = '正在连接直播间，正在复用已预热的服务…';
    const result = await window.laserAPI.connectTikLiveRoom({ room, secondaryRoom });
    renderTikLiveState(result?.state || await window.laserAPI.getTikLiveState());
    $('tikLiveHint').textContent = result?.ok
      ? `已连接，后台正在自动监控直播间，礼物与评论会同步进入队列${result?.secondaryActive ? '（副直播间已作为备用启动，主直播间开播后会自动关闭）' : ''}。`
      : (result?.retrying ? result.message : `连接失败：${result?.message || '未知错误'}`);
    $('tikLiveConnectRoom').disabled = false;
  });
  $('tikLiveDisconnectRoom').addEventListener('click', async () => {
    $('tikLiveDisconnectRoom').disabled = true;
    const result = await window.laserAPI.stopTikLiveServer();
    renderTikLiveState(result?.state || await window.laserAPI.getTikLiveState());
    $('tikLiveHint').textContent = '已断开监控（服务保持待命，下次连接可秒连）。';
  });

  $('lanPairingStart').addEventListener('click', async () => {
    const result = await window.laserAPI.startLanPairing();
    if (!result?.ok) {
      $('lanPairingHint').textContent = result?.message || '配对服务启动失败。';
      return;
    }
    renderLanPairingState(result.state);
    $('lanPairingHint').textContent = `配对服务已启动：手机可自动发现本机（HTTP ${lanPairingState.httpPort} / UDP ${lanPairingState.discoveryPort}）。`;
  });
  $('lanPairingStop').addEventListener('click', async () => {
    const result = await window.laserAPI.stopLanPairing();
    renderLanPairingState(result?.state || { running: false });
    $('lanPairingHint').textContent = '配对服务已停止。';
  });
  $('lanPairingAdd').addEventListener('click', async () => {
    const id = $('lanPairingDeviceId').value.trim();
    if (!/^[1-9]\d{5,7}$/.test(id)) {
      $('lanPairingHint').textContent = '设备 ID 必须是 6~8 位数字，且不能以 0 开头。';
      return;
    }
    const result = await window.laserAPI.addLanPairingDevice({ id, note: $('lanPairingDeviceNote').value.trim() });
    if (!result?.ok) {
      $('lanPairingHint').textContent = result?.message || '添加设备失败。';
      return;
    }
    $('lanPairingDeviceId').value = '';
    $('lanPairingDeviceNote').value = '';
    renderLanPairingState(result.state);
    $('lanPairingHint').textContent = `已登记设备 ${id}，手机点击“连接电脑”后即可在线。`;
  });
  $('lanPairingDevices').addEventListener('click', async event => {
    const button = event.target.closest('[data-pairing-action]');
    if (!button) return;
    const id = button.dataset.deviceId;
    const action = button.dataset.pairingAction;
    if (action === 'start') {
      button.disabled = true;
      $('lanPairingHint').textContent = '正在启动舞台推流并等待画面分片…';
      const result = await window.laserAPI.startLanPairingStream(id);
      renderLanPairingState(result?.state || {});
      $('lanPairingHint').textContent = result?.ok ? '推流命令已下发，等待手机确认播放。' : (result?.message || '启动推流失败。');
      return;
    }
    if (action === 'stop') {
      const result = await window.laserAPI.stopLanPairingStream(id);
      renderLanPairingState(result?.state || {});
      $('lanPairingHint').textContent = '已停止该设备的推流。';
      return;
    }
    if (action === 'remove') {
      const result = await window.laserAPI.removeLanPairingDevice(id);
      renderLanPairingState(result?.state || {});
      $('lanPairingHint').textContent = '已删除该设备。';
    }
  });
  $('lanPairingPort').addEventListener('change', () => patch('lanPairingPort', Math.max(1024, Math.min(65535, Number($('lanPairingPort').value) || 18080))));
  $('lanPairingDiscoveryPort').addEventListener('change', () => patch('lanPairingDiscoveryPort', Math.max(1024, Math.min(65535, Number($('lanPairingDiscoveryPort').value) || 18081))));
  $('lanPort').addEventListener('change', () => patch('lanStreamPort', Number($('lanPort').value) || 8765));
  $('lanFps').addEventListener('change', () => patch('lanStreamFps', Number($('lanFps').value) || 30));
  $('lanBitrate').addEventListener('change', () => patch('lanStreamBitrateKbps', Number($('lanBitrate').value) || 8000));
  $('lanLatencyProfile').addEventListener('change', () => patch('lanLatencyProfile', $('lanLatencyProfile').value));
  $('lanEncoderMode').addEventListener('change', () => patch('lanEncoderMode', $('lanEncoderMode').value));
  $('lanSystemAudioEnabled').addEventListener('change', async event => { await patch('lanSystemAudioEnabled', event.target.checked); $('lanSystemAudioVolume').disabled = !event.target.checked; });
  $('lanSystemAudioVolume').addEventListener('input', event => {
    const value = Number(event.target.value);
    $('lanSystemAudioVolumeValue').textContent = `${value}%`;
    if (lanStreamState.running && lanStreamState.systemAudioEnabled) {
      if (lanAudioVolumeTimer) clearTimeout(lanAudioVolumeTimer);
      lanAudioVolumeTimer = setTimeout(async () => {
        lanAudioVolumeTimer = null;
        const result = await window.laserAPI.setLanSystemAudioVolume(value);
        if (!result?.ok) $('lanStatus').textContent = `音量调整失败：${result?.message || '未知错误'}`;
      }, 90);
    }
  });
  $('lanSystemAudioVolume').addEventListener('change', async event => {
    const value = Number(event.target.value);
    if (lanStreamState.running && lanStreamState.systemAudioEnabled) {
      if (lanAudioVolumeTimer) clearTimeout(lanAudioVolumeTimer);
      lanAudioVolumeTimer = null;
      const result = await window.laserAPI.setLanSystemAudioVolume(value);
      if (!result?.ok) $('lanStatus').textContent = `音量调整失败：${result?.message || '未知错误'}`;
    } else {
      await patch('lanSystemAudioVolume', value);
    }
  });
  $('lanAddressSelect').addEventListener('change', async () => {
    config = await window.laserAPI.updateConfig({ lanStreamAddress: $('lanAddressSelect').value });
    renderLanStreamState(await window.laserAPI.getLanStreamState());
  renderLanWebRTCState(await window.laserAPI.getLanWebRTCState());
  });
  $('lanStart').addEventListener('click', async () => {
    $('lanStart').disabled = true;
    $('lanStatus').textContent = '正在启动独立舞台与 HLS 编码器…';
    const result = await window.laserAPI.startLanStream({
      port: Number($('lanPort').value) || 8765,
      fps: Number($('lanFps').value) || 30,
      bitrateKbps: Number($('lanBitrate').value) || 8000,
      latencyProfile: $('lanLatencyProfile').value || 'balanced',
      encoderMode: $('lanEncoderMode').value || 'auto',
      systemAudioEnabled: Boolean($('lanSystemAudioEnabled').checked),
      systemAudioVolume: Number($('lanSystemAudioVolume').value) || 0
    });
    renderLanStreamState(result?.state || await window.laserAPI.getLanStreamState());
    if (!result?.ok) {
      $('lanStatus').textContent = `启动失败：${result?.message || '未知错误'}`;
      $('lanStart').disabled = false;
    }
  });
  $('lanStop').addEventListener('click', async () => {
    $('lanStop').disabled = true;
    $('lanStatus').textContent = '正在停止编码器并关闭局域网服务…';
    const result = await window.laserAPI.stopLanStream();
    renderLanStreamState(result?.state || await window.laserAPI.getLanStreamState());
  });
  $('lanRefresh').addEventListener('click', async () => renderLanStreamState(await window.laserAPI.getLanStreamState()));
  $('webrtcPort').addEventListener('change', async () => patch('lanWebRTCPort', Number($('webrtcPort').value) || 8766));
  $('webrtcStart').addEventListener('click', async () => {
    $('webrtcStart').disabled = true;
    $('webrtcStatus').textContent = '正在启动 WebRTC 信令服务和独立舞台发送器…';
    const result = await window.laserAPI.startLanWebRTC({
      port: Number($('webrtcPort').value) || 8766,
      fps: Number($('lanFps').value) || 30,
      bitrateKbps: Number($('lanBitrate').value) || 8000,
      systemAudioEnabled: Boolean($('lanSystemAudioEnabled').checked),
      systemAudioVolume: Number($('lanSystemAudioVolume').value) || 0
    });
    renderLanWebRTCState(result?.state || await window.laserAPI.getLanWebRTCState());
    if (!result?.ok) $('webrtcStatus').textContent = `启动失败：${result?.message || '未知错误'}`;
  });
  $('webrtcStop').addEventListener('click', async () => {
    $('webrtcStop').disabled = true;
    $('webrtcStatus').textContent = '正在停止 WebRTC 接收会话…';
    const result = await window.laserAPI.stopLanWebRTC();
    renderLanWebRTCState(result?.state || await window.laserAPI.getLanWebRTCState());
  });
  $('lanCopyHost').addEventListener('click', async () => {
    const result = await window.laserAPI.copyLanStreamAddress('host');
    $('lanStatus').textContent = result?.ok ? '手机端主机地址已复制。' : (result?.message || '复制失败');
  });
  $('lanCopyUrl').addEventListener('click', async () => {
    const result = await window.laserAPI.copyLanStreamAddress('url');
    $('lanStatus').textContent = result?.ok ? '完整 HLS 播放地址已复制。' : (result?.message || '复制失败');
  });
  $('lanCopyDiagnostics')?.addEventListener('click', async () => {
    const result = await window.laserAPI.copyLanStreamAddress('diagnostics');
    $('lanStatus').textContent = result?.ok ? '手机 Safari 诊断页面地址已复制。' : (result?.message || '复制失败');
  });

  $('selectBackground').addEventListener('click', async () => {
    const result = await window.laserAPI.selectBackground();
    if (result) {
      config.backgroundUrl = result.backgroundUrl;
      config.backgroundName = result.backgroundName;
      config.backgroundMode = 'video';
      applyConfigToControls();
      if (!stageOpen) setVoiceStatus('背景视频已选择，切到「布局编辑」可先定位，点「启动独立舞台」查看实时效果', 'info');
    }
  });

  $('selectLightImage').addEventListener('click', async () => {
    const result = await window.laserAPI.selectLightImage();
    if (!result) return;
    config.lightImageUrl = result.lightImageUrl;
    config.lightImageName = result.lightImageName;
    applyConfigToControls();
    setVoiceStatus('光源图片已选择，可直接在舞台窗口里拖动位置、滚轮缩放', 'info');
  });

  $('clearLightImage').addEventListener('click', async () => {
    config = await window.laserAPI.clearLightImage();
    applyConfigToControls();
  });

  $('resetLightImagePos').addEventListener('click', async () => {
    const side = config.editorSelectedOrigin || 'left';
    const x = side === 'right' ? Number(config.originRightX ?? 85) : Number(config.originLeftX ?? 15);
    config = await window.laserAPI.updateConfig({ lightImageX: x, lightImageY: Number(config.originY ?? 87) });
    applyConfigToControls();
  });

  const rangeTimers = new Map();
  rangeIds.forEach(id => {
    $(id).addEventListener('input', () => {
      const value = Number($(id).value);
      $(`${id}Value`).textContent = outputFormat[id](value);
      // 数字实时跟随，写配置合并 80ms 内的多次拖动，避免每移动一像素就发一次 IPC。
      if (rangeTimers.has(id)) clearTimeout(rangeTimers.get(id));
      rangeTimers.set(id, setTimeout(() => {
        rangeTimers.delete(id);
        patch(id, value);
      }, 80));
    });
  });

  ['fireworksStrokeColor'].forEach(id => $(id).addEventListener('input', e => patch(id, e.target.value)));
  // 色板初始化已在页面加载时用 initPalette 完成，这里不再重复绑 custom-color / scan-color / fw-color
  ['autoColorCycle','mergeGiftEvents','showGiftCount','replaceNameEmoji','standbyAlways','fireworksEnabled','fireworksSound','autoSpeakComments'].forEach(id => $(id).addEventListener('change', e => patch(id, e.target.checked)));
  $('fireworksTest').addEventListener('click', async () => {
    if (!stageOpen) {
      await window.laserAPI.openStage();
      await new Promise(resolve => setTimeout(resolve, 900));
    }
    await window.laserAPI.updateConfig({ fireworksTestAt: Date.now() });
  });
  $('alwaysOnTop').addEventListener('change', e => {
    // 主进程在 update-config 里已经同步舞台置顶状态，这里只需保存配置。
    patch('alwaysOnTop', e.target.checked);
  });

  document.querySelectorAll('#originGroup button').forEach(button => button.addEventListener('click', async () => {
    document.querySelectorAll('#originGroup button').forEach(b => b.classList.remove('selected'));
    button.classList.add('selected');
    await patch('beamOrigin', button.dataset.value);
  }));
  document.querySelectorAll('#colorGroup button').forEach(button => button.addEventListener('click', async () => {
    document.querySelectorAll('#colorGroup button').forEach(b => b.classList.remove('selected'));
    button.classList.add('selected');
    await patch('colorMode', button.dataset.value);
    syncColorModeRows();
  }));
  document.querySelectorAll('input[name="bgMode"]').forEach(radio => radio.addEventListener('change', async () => {
    document.querySelectorAll('.radio-card').forEach(card => card.classList.toggle('selected', card.querySelector('input').checked));
    await patch('backgroundMode', radio.value);
  }));

  // 礼物测试：没启动独立舞台时自动拉起，否则右侧预览框里看不到烟花特效
  $('sendTest').addEventListener('click', async () => {
    const username = $('testName').value.trim() || 'Guest';
    const payload = { type: 'gift', username, giftName: $('testGift').value.trim() || 'Rose', giftCount: Math.max(1, Number($('testGiftCount').value) || 1), createdAt: Date.now(), test: true };
    if (!stageOpen) {
      window.laserAPI.openStage();
      toast('正在启动独立舞台...', 'ok');
      try { await waitStageReady(5000); } catch { toast('舞台启动超时，特效可能无法显示', 'err'); }
    }
    window.laserAPI.enqueueEvent(payload);
  });

  // 弹幕测试：同理
  $('sendComment').addEventListener('click', async () => {
    const username = $('testName').value.trim() || 'Guest';
    const comment = $('testComment').value.trim();
    if (!comment) return;
    if (!stageOpen) {
      window.laserAPI.openStage();
      toast('正在启动独立舞台...', 'ok');
      try { await waitStageReady(5000); } catch { toast('舞台启动超时，特效可能无法显示', 'err'); }
    }
    window.laserAPI.enqueueEvent({ type: 'comment', username, comment, createdAt: Date.now(), test: true });
    $('testComment').value = '';
  });

  // 等 stageOpen 变成 true（最多 timeout ms）
  function waitStageReady(timeout = 5000) {
    return new Promise((resolve, reject) => {
      if (stageOpen) return resolve();
      const start = Date.now();
      const t = setInterval(() => {
        if (stageOpen) { clearInterval(t); resolve(); }
        else if (Date.now() - start > timeout) { clearInterval(t); reject(new Error('timeout')); }
      }, 100);
    });
  }
  $('saveGiftRule').addEventListener('click', async () => {
    const giftName = $('giftRuleName').value.trim();
    let diamondMin = Math.max(0, Math.min(100000000, Math.floor(Number($('giftRuleDiamondMin').value) || 0)));
    let diamondMax = Math.max(0, Math.min(100000000, Math.floor(Number($('giftRuleDiamondMax').value) || 0)));
    if (diamondMax > 0 && diamondMin > diamondMax) [diamondMin, diamondMax] = [diamondMax, diamondMin];
    // 至少要有礼物名称或价格区间作为触发条件。
    if (!giftName && !diamondMin && !diamondMax) { $('giftRuleName').focus(); return; }
    const holdRaw = $('giftRuleHold').value.trim();
    const blinkRaw = $('giftRuleBlink').value.trim();
    const rule = {
      giftName,
      giftId: '',
      diamondMin,
      diamondMax,
      effectPreset: $('giftRuleEffect').value,
      voiceProfileId: $('giftRuleVoice').value,
      iconId: selectedGiftRuleIcon,
      holdSeconds: holdRaw === '' ? null : Math.max(0, Math.min(60, Number(holdRaw) || 0)),
      blinkSeconds: blinkRaw === '' ? 0 : Math.max(0, Math.min(60, Number(blinkRaw) || 0))
    };
    const ruleKey = item => item.giftId ? `id:${item.giftId}` : item.giftName ? `name:${String(item.giftName).toLocaleLowerCase()}` : `price:${Math.max(0, Number(item.diamondMin) || 0)}-${Math.max(0, Number(item.diamondMax) || 0)}`;
    const nextKey = giftName ? `name:${giftName.toLocaleLowerCase()}` : `price:${diamondMin}-${diamondMax}`;
    const rules = (config.giftEffectRules || []).filter(item => ruleKey(item) !== nextKey);
    rules.push(rule);
    config = await window.laserAPI.updateConfig({ giftEffectRules: rules });
    $('giftRuleName').value = '';
    $('giftRuleDiamondMin').value = '';
    $('giftRuleDiamondMax').value = '';
    $('giftRuleVoice').value = '';
    $('giftRuleHold').value = '';
    $('giftRuleBlink').value = '';
    selectedGiftRuleIcon = '';
    updateGiftRuleIconButton();
    renderInteractionRules();
  });
  $('bigGiftPriorityEnabled').addEventListener('change', event => patch('bigGiftPriorityEnabled', event.target.checked));
  $('bigGiftThreshold').addEventListener('change', event => patch('bigGiftThreshold', Math.max(0, Math.floor(Number(event.target.value) || 0))));
  $('giftRuleIconButton').addEventListener('click', openRuleIconPicker);
  $('ruleIconGrid').addEventListener('click', event => {
    const button = event.target.closest('button[data-icon-id]');
    if (!button) return;
    pendingGiftRuleIcon = button.dataset.iconId || '';
    renderRuleIconGrid();
  });
  $('ruleIconConfirm').addEventListener('click', () => {
    selectedGiftRuleIcon = pendingGiftRuleIcon;
    updateGiftRuleIconButton();
    closeRuleIconPicker();
  });
  $('ruleIconNone').addEventListener('click', () => {
    selectedGiftRuleIcon = '';
    pendingGiftRuleIcon = '';
    updateGiftRuleIconButton();
    closeRuleIconPicker();
  });
  $('ruleIconClose').addEventListener('click', closeRuleIconPicker);
  $('ruleIconOverlay').addEventListener('click', event => {
    if (event.target === $('ruleIconOverlay')) closeRuleIconPicker();
  });
  $('ruleIconCustomGrid').addEventListener('click', event => {
    const remove = event.target.closest('[data-icon-delete]');
    if (remove) { deleteCustomRuleIcon(remove.dataset.iconDelete); return; }
    if (event.target.closest('#ruleIconUpload')) { $('ruleIconFile').click(); return; }
    const choice = event.target.closest('[data-icon-id]');
    if (choice) {
      pendingGiftRuleIcon = choice.dataset.iconId || '';
      renderRuleIconGrid();
    }
  });
  $('ruleIconFile').addEventListener('change', async event => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await prepareCustomRuleIcon(file);
      if (!dataUrl) { window.laserAPI.showModal({kind:'error',title:'图片无效',message:'图标读取失败',detail:'请选择小于 3MB 的 PNG / JPG / WebP / SVG 图片。'}); return; }
      const customs = getCustomRuleIcons();
      if (customs.length >= 12) { window.laserAPI.showModal({kind:'warn',title:'数量超限',message:'自定义图标最多 12 个',detail:'请先删除不用的图标再添加。'}); return; }
      const icon = {
        id: `custom:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name: (file.name || '自定义图标').replace(/\.[^.]+$/, '').slice(0, 12) || '自定义图标',
        dataUrl
      };
      config = await window.laserAPI.updateConfig({ customRuleIcons: [...customs, icon] });
      pendingGiftRuleIcon = icon.id;
      renderRuleIconGrid();
    } catch {
      alert('图标读取失败，请换一张图片试试。');
    }
  });
  updateGiftRuleIconButton();
  $('fireworksOriginX').addEventListener('input', event => updateFireworksPositionPreview(Number(event.target.value)));
  updateFireworksPositionPreview();
  $('standbyText').addEventListener('input', event => {
    const value = event.target.value.slice(0, 24);
    config.standbyText = value;
    updateEditorTextPlaceholder();
    clearTimeout(standbyTextTimer);
    standbyTextTimer = setTimeout(() => {
      window.laserAPI.updateConfig({ standbyText: value }).then(next => { config = next; });
    }, 220);
  });
  $('saveUserRule').addEventListener('click', async () => {
    const key = $('userRuleKey').value.trim().replace(/^@/, '');
    const profileId = $('userRuleVoice').value;
    if (!key || !profileId) { $('userRuleKey').focus(); return; }
    const keyType = $('userRuleKeyType').value;
    const bindings = (config.userVoiceBindings || []).filter(item => !(item.keyType === keyType && String(item.key).toLocaleLowerCase() === key.toLocaleLowerCase()));
    bindings.push({ keyType, key, profileId });
    config = await window.laserAPI.updateConfig({ userVoiceBindings: bindings });
    $('userRuleKey').value = '';
    renderInteractionRules();
  });
  $('giftRuleList').addEventListener('click', async event => {
    const button = event.target.closest('button[data-rule-kind="gift"]');
    if (!button) return;
    const rules = [...(config.giftEffectRules || [])];
    rules.splice(Number(button.dataset.ruleIndex), 1);
    config = await window.laserAPI.updateConfig({ giftEffectRules: rules });
    renderInteractionRules();
  });
  $('userRuleList').addEventListener('click', async event => {
    const button = event.target.closest('button[data-rule-kind="user"]');
    if (!button) return;
    const bindings = [...(config.userVoiceBindings || [])];
    bindings.splice(Number(button.dataset.ruleIndex), 1);
    config = await window.laserAPI.updateConfig({ userVoiceBindings: bindings });
    renderInteractionRules();
  });
  $('showUserAvatar').addEventListener('change', event => patch('showUserAvatar', event.target.checked));
  $('eventHistoryEnabled').addEventListener('change', event => patch('eventHistoryEnabled', event.target.checked));
  $('clearEventHistory').addEventListener('click', async () => {
    const result = await window.laserAPI.clearEventHistory();
    if (result?.ok) { eventHistory = []; renderEventHistory(); }
  });
  $('exportEventHistory').addEventListener('click', async () => {
    const result = await window.laserAPI.exportEventHistory();
    if (result?.ok) $('historyCount').textContent = `已导出 ${result.count} 条`;
    else if (!result?.canceled) $('historyCount').textContent = result?.message || '导出失败';
  });

  $('queuePause').addEventListener('click', () => window.laserAPI.queueCommand({ action: queueState.paused ? 'resume' : 'pause' }));
  $('queueSkip').addEventListener('click', () => window.laserAPI.queueCommand({ action: 'skip-current' }));
  $('queueClear').addEventListener('click', () => window.laserAPI.queueCommand({ action: 'clear' }));
  $('queueList').addEventListener('click', e => {
    const button = e.target.closest('button[data-action]');
    const item = e.target.closest('.queue-item');
    if (!button || !item) return;
    window.laserAPI.queueCommand({ action: button.dataset.action, id: item.dataset.id });
  });
}

let updateState = { state: 'idle', enabled: false, version: '', percent: 0, message: '尚未检查更新', releaseNotes: '' };
let announcementState = { state: 'idle', items: [], unseen: [], message: '' };
let announcementPopupShown = false;
let updatePromptShown = false;

const UPDATE_BUTTON_TEXT = {
  idle: '检查更新',
  checking: '正在检查',
  latest: '已是最新',
  error: '检查更新',
  disabled: '检查更新'
};

function formatAnnouncementTime(timestamp) {
  if (!timestamp) return '';
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '';
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function createAnnouncementCard(item) {
  const card = document.createElement('article');
  const level = item?.level === 'important' || item?.level === 'warning' ? item.level : 'info';
  card.className = `announcement-card level-${level}`;
  const head = document.createElement('div');
  head.className = 'announcement-card-head';
  const title = document.createElement('b');
  title.textContent = String(item?.title || '软件公告');
  const time = document.createElement('time');
  time.textContent = formatAnnouncementTime(item?.publishedAt);
  head.append(title, time);
  card.append(head);
  if (item?.content) {
    const paragraph = document.createElement('p');
    paragraph.textContent = String(item.content);
    card.append(paragraph);
  }
  if (item?.link) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'btn btn-soft btn-mini announcement-link';
    link.textContent = String(item.linkText || '查看详情');
    link.addEventListener('click', () => window.laserAPI.openExternal(item.link));
    card.append(link);
  }
  return card;
}

function showAnnouncementPopup(items) {
  if (!Array.isArray(items) || !items.length) return;
  const body = $('announcementPopupBody');
  body.replaceChildren(...items.map(createAnnouncementCard));
  $('announcementPopupHint').textContent = items.length > 1 ? `共 ${items.length} 条新公告` : '来自官方发布';
  $('announcementPopup').hidden = false;
}

function renderAnnouncementCenter() {
  const body = $('announcementCenterBody');
  if (announcementState.items.length) {
    body.replaceChildren(...announcementState.items.map(createAnnouncementCard));
  } else {
    const empty = document.createElement('div');
    empty.className = 'announcement-empty';
    empty.textContent = announcementState.state === 'loading'
      ? '正在读取公告…'
      : (announcementState.message || '暂时没有新的公告');
    body.replaceChildren(empty);
  }
  $('announcementCenterHint').textContent = announcementState.state === 'ready'
    ? `共 ${announcementState.items.length} 条公告`
    : (announcementState.message || '');
}

function applyAnnouncements(payload) {
  if (!payload || typeof payload !== 'object') return;
  announcementState = {
    state: String(payload.state || 'idle'),
    items: Array.isArray(payload.items) ? payload.items : [],
    unseen: Array.isArray(payload.unseen) ? payload.unseen : [],
    message: String(payload.message || '')
  };
  $('announcementDot').hidden = announcementState.unseen.length === 0;
  if (!$('announcementCenter').hidden) renderAnnouncementCenter();
  if (!announcementPopupShown && announcementState.unseen.length) {
    announcementPopupShown = true;
    showAnnouncementPopup(announcementState.unseen);
  }
}

async function markAnnouncementsSeen() {
  const ids = announcementState.unseen.map(item => item.id);
  announcementState = { ...announcementState, unseen: [] };
  $('announcementDot').hidden = true;
  if (!ids.length) return;
  const payload = await window.laserAPI.markAnnouncementsSeen(ids).catch(() => null);
  if (payload) applyAnnouncements(payload);
}

async function openAnnouncementCenter() {
  announcementPopupShown = true;
  $('announcementCenter').hidden = false;
  renderAnnouncementCenter();
  markAnnouncementsSeen().catch(() => {});
  const payload = await window.laserAPI.refreshAnnouncements().catch(() => null);
  if (payload) applyAnnouncements(payload);
  renderAnnouncementCenter();
}

function formatSpeed(bytesPerSecond) {
  const value = Number(bytesPerSecond);
  if (!Number.isFinite(value) || value <= 0) return '';
  const kb = value / 1024;
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB/s` : `${Math.round(kb)} KB/s`;
}

function renderUpdateOverlay() {
  const state = updateState.state;
  const showProgress = state === 'downloading' || state === 'downloaded';
  const percent = Math.max(0, Math.min(100, Number(updateState.percent) || 0));
  $('updateOverlayTitle').textContent = state === 'downloaded' ? '新版本已就绪' : '软件更新';
  $('updateSummary').textContent = updateState.message || '正在检查更新…';
  $('updateProgressWrap').hidden = !showProgress;
  if (showProgress) {
    $('updateProgressBar').style.width = `${percent}%`;
    const speed = formatSpeed(updateState.bytesPerSecond);
    $('updateProgressText').textContent = state === 'downloaded'
      ? '下载完成，重启软件即可完成安装'
      : `已下载 ${percent}%${speed ? ` · ${speed}` : ''}`;
  }
  const notes = String(updateState.releaseNotes || '');
  $('updateNotes').hidden = !notes;
  if (notes) $('updateNotes').textContent = notes;
  $('updateInstall').hidden = state !== 'downloaded';
  $('updateHint').textContent = state === 'downloaded'
    ? '点击立即重启安装，或在退出软件时自动安装'
    : (updateState.enabled === false ? '当前版本未配置在线升级' : '检查更新不会中断正在进行的直播');
}

function openUpdateOverlay() {
  renderUpdateOverlay();
  $('updateOverlay').hidden = false;
}

function renderUpdateState(nextState) {
  if (!nextState || typeof nextState !== 'object') return;
  const previous = updateState;
  updateState = { ...previous, ...nextState };
  const state = updateState.state;
  const button = $('updateButton');
  const percent = Math.max(0, Math.min(100, Number(updateState.percent) || 0));
  $('updateButtonLabel').textContent = state === 'downloading'
    ? `下载中 ${percent}%`
    : (state === 'downloaded' ? '重启安装' : (UPDATE_BUTTON_TEXT[state] || '检查更新'));
  button.classList.toggle('is-busy', state === 'checking' || state === 'downloading' || state === 'downloaded');
  button.disabled = false;
  if (!$('updateOverlay').hidden) renderUpdateOverlay();
  if (state === 'downloaded' && previous.state !== 'downloaded' && !updatePromptShown) {
    updatePromptShown = true;
    openUpdateOverlay();
  }
}

async function handleCheckUpdate() {
  if (updateState.state === 'downloaded' || updateState.state === 'disabled') {
    openUpdateOverlay();
    return;
  }
  openUpdateOverlay();
  const result = await window.laserAPI.checkUpdate().catch(() => null);
  if (result) renderUpdateState(result);
  renderUpdateOverlay();
}

async function setupReleaseUi() {
  window.laserAPI.onUpdateState(state => renderUpdateState(state));
  window.laserAPI.onAnnouncements(payload => applyAnnouncements(payload));

  const info = await window.laserAPI.getReleaseInfo().catch(() => null);
  if (info?.version) {
    $('footerVersion').textContent = info.version;
    $('sidebarVersion').textContent = `图匠舞台引擎 · ${info.version}`;
  }

  $('announcementButton').addEventListener('click', openAnnouncementCenter);
  $('updateButton').addEventListener('click', handleCheckUpdate);

  const dismissPopup = () => {
    $('announcementPopup').hidden = true;
    markAnnouncementsSeen().catch(() => {});
  };
  $('announcementConfirm').addEventListener('click', dismissPopup);
  $('announcementPopupClose').addEventListener('click', dismissPopup);
  $('announcementOpenCenter').addEventListener('click', () => {
    $('announcementPopup').hidden = true;
    openAnnouncementCenter();
  });

  $('announcementCenterClose').addEventListener('click', () => { $('announcementCenter').hidden = true; });
  $('announcementCenterDone').addEventListener('click', () => { $('announcementCenter').hidden = true; });
  $('announcementRefresh').addEventListener('click', async () => {
    $('announcementRefresh').disabled = true;
    const payload = await window.laserAPI.refreshAnnouncements().catch(() => null);
    if (payload) applyAnnouncements(payload);
    renderAnnouncementCenter();
    $('announcementRefresh').disabled = false;
  });

  $('updateOverlayClose').addEventListener('click', () => { $('updateOverlay').hidden = true; });
  $('updateLater').addEventListener('click', () => { $('updateOverlay').hidden = true; });
  $('updateInstall').addEventListener('click', async () => {
    const button = $('updateInstall');
    button.disabled = true;
    button.textContent = '正在重启…';
    const result = await window.laserAPI.installUpdate().catch(() => null);
    if (!result?.ok) {
      button.disabled = false;
      button.textContent = '立即重启安装';
      $('updateHint').textContent = result?.message || '启动安装失败';
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    $('announcementPopup').hidden = true;
    $('announcementCenter').hidden = true;
    $('updateOverlay').hidden = true;
  });

  const [updateSnapshot, announcementPayload] = await Promise.all([
    window.laserAPI.getUpdateState().catch(() => null),
    window.laserAPI.getAnnouncements().catch(() => null)
  ]);
  if (updateSnapshot) renderUpdateState(updateSnapshot);
  if (announcementPayload) applyAnnouncements(announcementPayload);
}

init().catch(err => console.error('Control init failed:', err));
