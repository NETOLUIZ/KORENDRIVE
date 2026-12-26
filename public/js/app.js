import { api } from './api.js';

// Muita rua pequena (loteamento, conjunto residencial) não tem o número da
// casa mapeado no OpenStreetMap — a busca só confirma a rua. Sem isso, ao
// clicar na sugestão o número que a pessoa digitou (ex: "495") seria
// substituído pelo endereço genérico da rua.
function extractHouseNumber(query) {
  const match = query.match(/\b(\d{1,6})\b(?!.*\d)/);
  return match ? match[1] : null;
}

function buildFinalAddress(rawQuery, displayName) {
  const houseNumber = extractHouseNumber(rawQuery);
  if (!houseNumber || displayName.includes(houseNumber)) return displayName;

  const firstComma = displayName.indexOf(',');
  if (firstComma === -1) return `${displayName}, ${houseNumber}`;
  return `${displayName.slice(0, firstComma)}, ${houseNumber}${displayName.slice(firstComma)}`;
}

// Estado global da aplicação no frontend
const state = {
  currentScreen: 'cockpit',
  driver: null,
  vehicles: [],
  rates: null,
  expenses: [],
  metrics: null,
  rides: [],
  pendingRides: [],
  // "Cheguei ao local" é só um toggle de tela — não existe rastreamento de
  // GPS real pra detectar chegada, então o próprio motorista confirma.
  arrivedRideIds: new Set()
};

// Expor funções globais para os handlers inline do HTML
window.navigateTo = navigateTo;
window.handleToggleStatus = handleToggleStatus;
window.togglePasswordVisibility = togglePasswordVisibility;
window.handleLoginSubmit = handleLoginSubmit;
window.openForgotPassword = openForgotPassword;
window.handleForgotRequest = handleForgotRequest;
window.handleForgotResend = handleForgotResend;
window.handleForgotReset = handleForgotReset;
window.handleRegister = handleRegister;
window.setHistoryPreset = setHistoryPreset;
window.applyHistoryDates = applyHistoryDates;
window.setHistoryStatus = setHistoryStatus;
window.loadMoreHistory = loadMoreHistory;
window.handleAddVehicle = handleAddVehicle;
window.handleDriverPhotoCapture = handleDriverPhotoCapture;
window.handleProfilePhotoChange = handleProfilePhotoChange;
window.openExpenseModal = openExpenseModal;
window.closeExpenseModal = closeExpenseModal;
window.handleNewExpenseSubmit = handleNewExpenseSubmit;
window.copyDirectLink = copyDirectLink;
window.shareDirectLinkWhatsApp = shareDirectLinkWhatsApp;
window.handleSaveRates = handleSaveRates;
window.calculateSimulation = calculateSimulation;
window.shareSimulatedQuote = shareSimulatedQuote;
window.activateVehicle = activateVehicle;
window.openRideModal = openRideModal;
window.closeRideModal = closeRideModal;
window.handleNewRideSubmit = handleNewRideSubmit;
window.handleLogout = handleLogout;
window.handleExportData = handleExportData;
window.openDeleteAccountModal = openDeleteAccountModal;
window.closeDeleteAccountModal = closeDeleteAccountModal;
window.handleConfirmDeleteAccount = handleConfirmDeleteAccount;
window.handleAcceptRide = handleAcceptRide;
window.handleRejectRide = handleRejectRide;
window.handleMarkArrived = handleMarkArrived;
window.handleStartRide = handleStartRide;
window.handleCompleteRide = handleCompleteRide;
window.navigateToRidePoint = navigateToRidePoint;

// Inicialização
document.addEventListener('DOMContentLoaded', async () => {
  initRideAddressAutocomplete();

  const ref = new URLSearchParams(location.search).get('ref');
  if (ref) {
    state.adminRefToken = ref;
    document.getElementById('ref-banner')?.classList.remove('hidden');
    navigateTo('register-step1');
    return;
  }

  // Só entra direto no cockpit se já existir uma sessão válida de verdade
  if (api.getToken()) {
    const ok = await loadInitialData();
    if (ok) {
      const screen = decidePostAuthScreen(state.driver);
      navigateTo(screen);
      if (screen === 'cockpit') startPendingRidesPolling();
      return;
    }
  }

  navigateTo('login');
});

// ============================================================================
// Pedidos de Corrida (Link Direto) — pedido do passageiro aparece aqui pro
// motorista aceitar, navegar até a origem e iniciar a corrida. Sem push
// (fora de escopo por enquanto): só atualiza enquanto o app está aberto,
// via polling a cada 15s.
// ============================================================================
let pendingRidesPollingStarted = false;
let locationWatchId = null;
let trackedRideId = null;

function startRideLocationSharing(rideId) {
  if (!navigator.geolocation || trackedRideId === rideId) return;
  stopRideLocationSharing();
  trackedRideId = rideId;
  locationWatchId = navigator.geolocation.watchPosition(pos => {
    api.updateRideLocation(rideId, pos.coords.latitude, pos.coords.longitude).catch(() => {});
  }, () => showToast('Localização indisponível; a corrida continua normalmente.'), { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 });
}
function stopRideLocationSharing() { if (locationWatchId !== null) navigator.geolocation.clearWatch(locationWatchId); locationWatchId = null; trackedRideId = null; }

function startPendingRidesPolling() {
  if (pendingRidesPollingStarted) return;
  pendingRidesPollingStarted = true;
  pollPendingRides();
  setInterval(pollPendingRides, 15000);
}

async function pollPendingRides() {
  try {
    const res = await api.getPendingRides();
    if (res.rides) {
      state.pendingRides = res.rides;
      renderPendingRides();
    }
  } catch (err) {
    console.error('Erro ao buscar pedidos de corrida:', err);
  }
}

function renderPendingRides() {
  const card = document.getElementById('pending-rides-card');
  const listEl = document.getElementById('pending-rides-list');
  if (!card || !listEl) return;

  if (state.pendingRides.length === 0) {
    card.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }
  card.classList.remove('hidden');

  listEl.innerHTML = state.pendingRides.map(r => {
    const arrived = state.arrivedRideIds.has(r.id);

    let actions = '';
    if (r.status === 'requested') {
      actions = `
        <button onclick="handleRejectRide(${r.id})" class="flex-1 py-2 rounded-lg border border-surface-border text-slate-400 text-xs font-semibold">Recusar</button>
        <button onclick="handleAcceptRide(${r.id})" class="flex-1 py-2 rounded-lg bg-brand text-black text-xs font-bold">Aceitar</button>
      `;
    } else if (r.status === 'accepted' && !arrived) {
      actions = `
        <button onclick="navigateToRidePoint(${r.id}, 'origin')" class="flex-1 py-2 rounded-lg border border-brand text-brand text-xs font-bold flex items-center justify-center gap-1"><span class="material-symbols-outlined text-sm">near_me</span>Navegar</button>
        <button onclick="handleMarkArrived(${r.id})" class="flex-1 py-2 rounded-lg bg-brand text-black text-xs font-bold">Cheguei ao local</button>
      `;
    } else if (r.status === 'accepted' && arrived) {
      actions = `
        <button onclick="handleRejectRide(${r.id})" class="flex-1 py-2 rounded-lg border border-surface-border text-slate-400 text-xs font-semibold">Cancelar</button>
        <button onclick="handleStartRide(${r.id})" class="flex-1 py-2 rounded-lg bg-brand text-black text-xs font-bold">Iniciar Corrida</button>
      `;
    } else if (r.status === 'in_progress') {
      actions = `<button onclick="handleCompleteRide(${r.id})" class="w-full py-2 rounded-lg bg-brand text-black text-xs font-bold">Finalizar Corrida</button>`;
    }

    return `
      <div class="p-3 rounded-xl bg-surface-subtle border border-surface-border space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold text-white">${escapeHtml(r.passenger_name)}</span>
          <span class="text-xs font-extrabold text-brand">R$ ${Number(r.fare).toFixed(2).replace('.', ',')}</span>
        </div>
        <div class="text-[10px] text-slate-400 flex flex-col gap-0.5">
          <div class="flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span><span>${escapeHtml(r.origin)}</span></div>
          <div class="flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-brand"></span><span>${escapeHtml(r.destination)}</span></div>
        </div>
        <div class="flex gap-2 pt-1">${actions}</div>
      </div>
    `;
  }).join('');
}

// Navega até um ponto (origem ou destino) de uma corrida pendente. Prefere
// coordenadas (mais preciso) — se a corrida não tiver (passageiro digitou o
// endereço sem clicar numa sugestão do autocomplete), cai pro texto do
// endereço: o próprio Waze geocodifica a partir de rua+número+bairro+cidade.
function navigateToRidePoint(rideId, point) {
  const ride = state.pendingRides.find(r => r.id === rideId);
  if (!ride) return;
  const lat = point === 'origin' ? ride.origin_lat : ride.destination_lat;
  const lng = point === 'origin' ? ride.origin_lng : ride.destination_lng;
  const address = point === 'origin' ? ride.origin : ride.destination;
  openWazeNavigation(lat, lng, address);
}

function openWazeNavigation(lat, lng, address) {
  const target = lat != null && lng != null ? `ll=${lat},${lng}` : `q=${encodeURIComponent(address || '')}`;
  window.open(`https://waze.com/ul?${target}&navigate=yes`, '_blank');
}

async function handleAcceptRide(id) {
  const res = await api.acceptRide(id);
  if (res.success) { startRideLocationSharing(id); showToast('Corrida aceita! Compartilhando localização.'); pollPendingRides(); }
  else showToast(res.error || 'Erro ao aceitar corrida.');
}

async function handleRejectRide(id) {
  const res = await api.cancelRide(id);
  if (res.success) { if (trackedRideId === id) stopRideLocationSharing(); showToast('Pedido recusado.'); state.arrivedRideIds.delete(id); pollPendingRides(); }
  else showToast(res.error || 'Erro ao recusar pedido.');
}

function handleMarkArrived(id) {
  state.arrivedRideIds.add(id);
  renderPendingRides();
}

async function handleStartRide(id) {
  const res = await api.startRide(id);
  if (res.success) {
    showToast('Corrida iniciada!');
    navigateToRidePoint(id, 'destination');
    pollPendingRides();
  } else {
    showToast(res.error || 'Erro ao iniciar corrida.');
  }
}

async function handleCompleteRide(id) {
  const res = await api.completeRide(id);
  if (res.success) {
    if (trackedRideId === id) stopRideLocationSharing();
    showToast('Corrida finalizada!');
    state.arrivedRideIds.delete(id);
    pollPendingRides();
    loadWeekSummary();
  } else {
    showToast(res.error || 'Erro ao finalizar corrida.');
  }
}

// Navegação entre telas
function navigateTo(screenId) {
  state.currentScreen = screenId;

  // Esconder todas as telas
  document.querySelectorAll('.screen-view').forEach(view => {
    view.classList.add('hidden');
  });

  // Mostrar a tela selecionada
  const targetView = document.getElementById(`view-${screenId}`);
  if (targetView) {
    targetView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Atualizar botões do seletor superior
  document.querySelectorAll('.screen-tab').forEach(btn => {
    if (btn.dataset.screen === screenId) {
      btn.className = 'screen-tab px-2.5 py-1 rounded-full bg-brand text-black font-semibold shadow transition whitespace-nowrap';
    } else {
      btn.className = 'screen-tab px-2.5 py-1 rounded-full text-slate-400 hover:text-white transition whitespace-nowrap';
    }
  });

  // Atualizar bottom dock navigation
  const bottomNav = document.getElementById('app-bottom-nav');
  const mainScreens = ['cockpit', 'expenses', 'rides', 'history', 'profile'];
  
  if (mainScreens.includes(screenId)) {
    bottomNav.classList.remove('hidden');
    document.querySelectorAll('.nav-btn').forEach(btn => {
      if (btn.dataset.nav === screenId) {
        btn.classList.add('text-brand');
        btn.classList.remove('text-slate-400');
      } else {
        btn.classList.remove('text-brand');
        btn.classList.add('text-slate-400');
      }
    });
  } else {
    // Esconder o bottom dock nas telas de auth/registro
    bottomNav.classList.add('hidden');
  }

  // Recarregar dados se entrar nas telas relevantes
  if (screenId === 'expenses') loadExpenses();
  if (screenId === 'rides') loadRidesAndRates();
  if (screenId === 'history') openHistory();
  if (screenId === 'profile') loadProfile();
  if (screenId === 'pending-approval') updatePendingApprovalUI();
}

// Pra onde ir depois de login/registro/boot: Cockpit só se o cadastro já foi
// aprovado — senão (pending/rejected) cai na tela de status, nunca no resto do app.
function decidePostAuthScreen(driver) {
  if (!driver) return 'login';
  return driver.approval_status === 'approved' ? 'cockpit' : 'pending-approval';
}

function updatePendingApprovalUI() {
  const d = state.driver;
  if (!d) return;
  const isRejected = d.approval_status === 'rejected';

  const titleEl = document.getElementById('pending-title');
  if (titleEl) titleEl.textContent = isRejected ? 'Cadastro não aprovado' : 'Cadastro em análise';

  const messageEl = document.getElementById('pending-message');
  if (messageEl) {
    messageEl.textContent = isRejected
      ? 'Seu cadastro não foi aprovado desta vez.'
      : 'Seu cadastro está em análise. Você será avisado por WhatsApp assim que for aprovado.';
  }

  const reasonBox = document.getElementById('pending-reason-box');
  const reasonText = document.getElementById('pending-reason-text');
  const showReason = isRejected && Boolean(d.rejection_reason);
  if (reasonBox) reasonBox.classList.toggle('hidden', !showReason);
  if (reasonText && showReason) reasonText.textContent = d.rejection_reason;
}

// Carregamento inicial de dados. Retorna false se a sessão não for mais válida.
async function loadInitialData() {
  try {
    const profileData = await api.getProfile();
    if (!profileData.driver) {
      api.setToken(null);
      return false;
    }
    state.driver = profileData.driver;
    state.vehicles = profileData.vehicles;
    state.rates = profileData.rates;
    updateCockpitUI();
    updateProfileUI();
    renderProfileVehicles();
    applyDriverPermissionsUI();
    loadWeekSummary();
    return true;
  } catch (err) {
    console.error('Erro ao carregar dados iniciais:', err);
    return false;
  }
}

// Aplicar as permissões definidas pelo admin na interface do motorista
function applyDriverPermissionsUI() {
  const d = state.driver;
  if (!d) return;

  const canEditRates = d.can_edit_rates !== false;
  document.querySelectorAll('#form-rates input').forEach(i => { i.disabled = !canEditRates; });
  const ratesSubmitBtn = document.querySelector('#form-rates button[type="submit"]');
  if (ratesSubmitBtn) ratesSubmitBtn.disabled = !canEditRates;
  document.getElementById('rates-locked-msg')?.classList.toggle('hidden', canEditRates);

  const canShareLink = d.can_share_direct_link !== false;
  document.getElementById('direct-link-card')?.classList.toggle('hidden', !canShareLink);
  document.getElementById('direct-link-locked-msg')?.classList.toggle('hidden', canShareLink);

  const linkEl = document.getElementById('direct-link-url');
  if (linkEl && d.public_slug) {
    linkEl.textContent = `${location.origin}/p/${d.public_slug}`;
  }
}

// Iniciais do nome pro avatar — não existe upload de foto de perfil, então
// usar um stranger de banco de imagem (como era antes) mostrava a mesma foto
// fake pra todo motorista novo.
function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  const first = parts[0]?.[0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase() || '?';
}

// Atualizar interface do Cockpit Pro
function updateCockpitUI() {
  if (!state.driver) return;
  const d = state.driver;

  const driverNameEl = document.getElementById('cockpit-driver-name');
  if (driverNameEl) driverNameEl.textContent = d.name;

  const avatarEl = document.getElementById('cockpit-avatar-initials');
  setAvatar(avatarEl, d);

  const categoryEl = document.getElementById('cockpit-category-badge');
  if (categoryEl) categoryEl.textContent = d.category || 'Novato';

  const earningsEl = document.getElementById('cockpit-earnings');
  if (earningsEl) earningsEl.textContent = `R$ ${Number(d.today_earnings || 0).toFixed(2).replace('.', ',')}`;

  const ridesEl = document.getElementById('cockpit-rides');
  if (ridesEl) ridesEl.textContent = d.today_rides || 0;

  const hoursEl = document.getElementById('cockpit-hours');
  if (hoursEl) hoursEl.textContent = d.today_hours || '0h 00m';

  const kmEl = document.getElementById('cockpit-km');
  if (kmEl) kmEl.textContent = `${d.km_driven || 0} km`;

  const fuelEl = document.getElementById('cockpit-fuel-efficiency');
  if (fuelEl) fuelEl.textContent = d.fuel_efficiency ? `${d.fuel_efficiency} km/L` : '—';

  // Veículo ativo
  const activeVeh = state.vehicles.find(v => v.is_active) || state.vehicles[0];
  const vehInfoEl = document.getElementById('cockpit-vehicle-info');
  if (vehInfoEl && activeVeh) {
    vehInfoEl.textContent = `${activeVeh.model} • ${activeVeh.plate}`;
  }

  // Status Online / Offline
  applyStatusVisuals(d.status === 'online');
}

// Atualizar a tela de Perfil com os dados reais do motorista (antes ficava
// com nota/categoria/data de cadastro fixas no HTML, iguais pra qualquer
// motorista novo).
function updateProfileUI() {
  if (!state.driver) return;
  const d = state.driver;

  const nameEl = document.getElementById('profile-driver-name');
  if (nameEl) nameEl.textContent = d.name;

  const avatarEl = document.getElementById('profile-avatar-initials');
  setAvatar(avatarEl, d);

  const categoryEl = document.getElementById('profile-category-badge');
  if (categoryEl) categoryEl.textContent = d.category || 'Novato';

  const memberSinceEl = document.getElementById('profile-member-since');
  if (memberSinceEl && d.created_at) {
    const date = new Date(d.created_at);
    const label = date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    memberSinceEl.textContent = `Membro desde ${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  }

  const ratingEl = document.getElementById('profile-rating');
  if (ratingEl) ratingEl.textContent = d.rating ? `${Number(d.rating).toFixed(2)} ★` : 'Novo';

  const acceptanceEl = document.getElementById('profile-acceptance');
  if (acceptanceEl) acceptanceEl.textContent = `${d.acceptance_rate || 0}%`;

  const cancellationEl = document.getElementById('profile-cancellation');
  if (cancellationEl) cancellationEl.textContent = `${d.cancellation_rate || 0}%`;

  const pixKeyEl = document.getElementById('profile-pix-key');
  if (pixKeyEl) pixKeyEl.textContent = state.rates?.pix_key || 'Nenhuma chave cadastrada';
}

// Visual do status Online / Offline
function applyStatusVisuals(isOnline) {
  const btn = document.getElementById('btn-toggle-online');
  const lbl = document.getElementById('lbl-toggle-status');
  const dot = document.getElementById('cockpit-avatar-dot');
  const profileSwitch = document.getElementById('profile-availability');

  if (isOnline) {
    if (btn) btn.className = 'px-3.5 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5 bg-brand text-black shadow-lg shadow-brand/25 transition active:scale-95';
    if (lbl) lbl.textContent = 'ONLINE';
    if (dot) {
      dot.className = 'absolute -bottom-1 -right-1 w-3.5 h-3.5 bg-brand rounded-full border-2 border-surface-card pulse-online';
    }
    if (profileSwitch) profileSwitch.checked = true;
  } else {
    if (btn) btn.className = 'px-3.5 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5 bg-slate-800 text-slate-400 border border-slate-700 transition active:scale-95';
    if (lbl) lbl.textContent = 'OFFLINE';
    if (dot) {
      dot.className = 'absolute -bottom-1 -right-1 w-3.5 h-3.5 bg-slate-500 rounded-full border-2 border-surface-card';
    }
    if (profileSwitch) profileSwitch.checked = false;
  }
}

// Alternar status
async function handleToggleStatus() {
  try {
    const res = await api.toggleStatus();
    if (res.success) {
      state.driver.status = res.status;
      applyStatusVisuals(res.status === 'online');
      showToast(res.status === 'online' ? 'Você está ONLINE para corridas!' : 'Você agora está OFFLINE.');
    }
  } catch (err) {
    showToast('Erro ao alternar status.');
  }
}

function togglePasswordVisibility(inputId) {
  const input = document.getElementById(inputId);
  if (input) {
    input.type = input.type === 'password' ? 'text' : 'password';
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  const identifier = document.getElementById('login-input-id').value;
  const password = document.getElementById('login-input-pwd')?.value || '';

  showToast('Autenticando...');
  try {
    const res = await api.login(identifier, password);
    if (res.success) {
      showToast(`Bem-vindo, ${res.driver.name}!`);
      await loadInitialData();
      const screen = decidePostAuthScreen(state.driver);
      navigateTo(screen);
      if (screen === 'cockpit') startPendingRidesPolling();
    } else {
      showToast(res.error || 'Credenciais inválidas.');
    }
  } catch (err) {
    showToast('Erro ao autenticar. Tente novamente.');
  }
}

// ---------------------------------------------------------------------------
// Recuperação de senha (código por WhatsApp)
// ---------------------------------------------------------------------------
// Guarda o identificador entre as duas etapas; o código nunca é guardado aqui.
let forgotIdentifier = '';

function showForgotStep(step) {
  document.getElementById('form-forgot-request').classList.toggle('hidden', step !== 1);
  document.getElementById('form-forgot-reset').classList.toggle('hidden', step !== 2);
  document.getElementById('forgot-subtitle').textContent = step === 1
    ? 'Informe seu e-mail, CPF ou telefone. Vamos enviar um código de 6 dígitos para o seu WhatsApp.'
    : 'Digite o código que chegou no seu WhatsApp e escolha a nova senha.';
}

function openForgotPassword() {
  // Reaproveita o que a pessoa já digitou no login.
  document.getElementById('forgot-input-id').value = document.getElementById('login-input-id').value.trim();
  document.getElementById('form-forgot-reset').reset();
  showForgotStep(1);
  navigateTo('forgot-password');
}

async function requestResetCode(identifier) {
  const res = await api.forgotPassword(identifier);
  if (res.success) {
    forgotIdentifier = identifier;
    showToast('Se a conta existir, o código foi enviado por WhatsApp.');
    showForgotStep(2);
    document.getElementById('forgot-input-code').focus();
  } else {
    showToast(res.error || 'Não foi possível enviar o código.');
  }
  return res;
}

async function handleForgotRequest(event) {
  event.preventDefault();
  const btn = document.getElementById('forgot-request-btn');
  btn.disabled = true;
  try {
    await requestResetCode(document.getElementById('forgot-input-id').value.trim());
  } finally {
    btn.disabled = false;
  }
}

async function handleForgotResend() {
  const btn = document.getElementById('forgot-resend-btn');
  btn.disabled = true;
  await requestResetCode(forgotIdentifier);
  // O servidor segura reenvios por 60s; o botão fica travado o mesmo tempo
  // pra a pessoa não achar que clicou e nada aconteceu.
  setTimeout(() => { btn.disabled = false; }, 60000);
}

async function handleForgotReset(event) {
  event.preventDefault();
  const code = document.getElementById('forgot-input-code').value.trim();
  const pwd = document.getElementById('forgot-input-pwd').value;
  const pwd2 = document.getElementById('forgot-input-pwd2').value;

  if (pwd !== pwd2) return showToast('As senhas não conferem.');

  const res = await api.resetPassword(forgotIdentifier, code, pwd);
  if (res.success) {
    showToast(res.message || 'Senha redefinida!');
    document.getElementById('login-input-id').value = forgotIdentifier;
    document.getElementById('login-input-pwd').value = '';
    navigateTo('login');
  } else {
    showToast(res.error || 'Não foi possível redefinir a senha.');
  }
}

// Exibir erro fixo destacado no formulário de cadastro
function showRegisterError(element, message) {
  if (element) {
    element.innerHTML = `
      <span class="material-symbols-outlined text-base text-red-400 shrink-0">error</span>
      <span class="leading-tight">${message}</span>
    `;
    element.classList.remove('hidden');
    element.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

// Foto do motorista: recorte quadrado centralizado, reduzido pra 400px e comprimido.
// Ela viaja no JSON do perfil e da página pública do link, então precisa ser leve.
function squarePhotoFile(file, size = 400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = Math.min(size, side);
        canvas.getContext('2d').drawImage(
          img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height
        );
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Não foi possível ler essa imagem. Tente outra foto (JPG ou PNG).'));
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Escolha da foto no cadastro (câmera ou galeria)
async function handleDriverPhotoCapture(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    state.driverPhotoData = await squarePhotoFile(file);
  } catch (err) {
    showToast(err.message || 'Não foi possível usar essa foto.');
    return;
  }
  const preview = document.getElementById('reg-photo-preview');
  preview.src = state.driverPhotoData;
  preview.classList.remove('hidden');
  document.getElementById('reg-photo-placeholder').classList.add('hidden');
  document.getElementById('reg-photo-label').textContent = 'Foto escolhida — toque para trocar';
}

// Troca a foto depois de cadastrado (toque no avatar do Perfil)
async function handleProfilePhotoChange(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const photo = await squarePhotoFile(file);
    const res = await api.updatePhoto(photo);
    if (!res.success) return showToast(res.error || 'Não foi possível salvar a foto.');
    state.driver.photo_url = res.photo_url;
    updateProfileUI();
    updateCockpitUI();
    showToast('Foto atualizada! O passageiro já vê a nova foto no seu link.');
  } catch (err) {
    showToast(err.message || 'Não foi possível salvar a foto.');
  }
}

// Mostra a foto no avatar; sem foto, as iniciais.
function setAvatar(el, driver) {
  if (!el) return;
  el.textContent = '';
  if (driver.photo_url) {
    const img = document.createElement('img');
    img.src = driver.photo_url;
    img.alt = driver.name;
    img.className = 'w-full h-full object-cover';
    el.appendChild(img);
  } else {
    el.textContent = getInitials(driver.name);
  }
}

// Normaliza o que a pessoa digitou na placa (ABC-1D23 → ABC1D23)
const cleanPlate = (value) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
const PLATE_PATTERN = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/;

async function afterAuth() {
  await loadInitialData();
  const screen = decidePostAuthScreen(state.driver);
  navigateTo(screen);
  if (screen === 'cockpit') startPendingRidesPolling();
}

// Cadastro em uma tela só: foto, nome, celular, senha e carro
async function handleRegister(event) {
  event.preventDefault();
  const errorEl = document.getElementById('register-error');
  const submitBtn = document.getElementById('btn-submit-register');
  errorEl.classList.add('hidden');
  const fail = (msg) => { showRegisterError(errorEl, msg); showToast(msg); };

  if (!document.getElementById('reg-terms-accept').checked) {
    return fail('É necessário aceitar os Termos de Uso e a Política de Privacidade para prosseguir.');
  }
  if (!state.driverPhotoData) return fail('Escolha uma foto sua. É ela que o passageiro vê no seu link.');

  const name = document.getElementById('reg-name').value.trim();
  const phone = document.getElementById('reg-phone').value.trim();
  const password = document.getElementById('reg-pwd').value;
  const plate = cleanPlate(document.getElementById('reg-plate').value);
  const model = document.getElementById('reg-model').value.trim();
  const color = document.getElementById('reg-color').value.trim();

  if (!name || !phone || !password || !plate || !model || !color) return fail('Por favor, preencha todos os campos.');
  if (password.length < 6) return fail('A senha precisa ter pelo menos 6 caracteres.');
  if (!PLATE_PATTERN.test(plate)) return fail('Placa inválida. Use o formato ABC1D23 ou ABC1234.');

  const originalBtnHtml = submitBtn.innerHTML;
  submitBtn.disabled = true;
  submitBtn.innerHTML = `
    <span class="inline-block w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin"></span>
    <span>Criando sua conta...</span>
  `;

  try {
    const regRes = await api.registerDriver({
      name, phone, password,
      photo_url: state.driverPhotoData,
      admin_ref: state.adminRefToken || null,
      terms_accepted: true
    });
    if (!regRes.success) return fail(regRes.error || 'Erro ao criar a conta.');
    state.driver = regRes.driver;

    // A sessão já existe (o cadastro devolve o token), então o carro entra na mesma conta.
    const vehRes = await api.registerVehicle({ plate, model, color });
    if (vehRes && (vehRes.success || vehRes.vehicle)) {
      showToast('Cadastro concluído com sucesso!');
    } else {
      showToast('Conta criada, mas o carro não foi salvo. Adicione em Perfil > Veículos.');
    }
    await afterAuth();
  } catch (err) {
    console.error('Erro detalhado no cadastro:', err);
    fail(err.message || 'Erro inesperado ao concluir o cadastro. Verifique a conexão com o servidor.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalBtnHtml;
  }
}

// Adicionar outro carro (Perfil > Veículos > Adicionar)
async function handleAddVehicle(event) {
  event.preventDefault();
  const errorEl = document.getElementById('register-step2-error');
  const submitBtn = document.getElementById('btn-submit-step2');
  errorEl.classList.add('hidden');

  const plate = cleanPlate(document.getElementById('reg-veh-plate').value);
  const model = document.getElementById('reg-veh-model').value.trim();
  const color = document.getElementById('reg-veh-color').value.trim();

  if (!PLATE_PATTERN.test(plate)) {
    const msg = 'Placa inválida. Use o formato ABC1D23 ou ABC1234.';
    showRegisterError(errorEl, msg);
    return showToast(msg);
  }
  if (!model || !color) {
    const msg = 'Informe o modelo e a cor do carro.';
    showRegisterError(errorEl, msg);
    return showToast(msg);
  }

  submitBtn.disabled = true;
  try {
    const res = await api.registerVehicle({ plate, model, color });
    if (res && (res.success || res.vehicle)) {
      showToast('Veículo adicionado!');
      event.target.reset();
      await loadInitialData();
      navigateTo('profile');
    } else {
      const msg = (res && res.error) || 'Erro ao cadastrar veículo.';
      showRegisterError(errorEl, msg);
      showToast(msg);
    }
  } finally {
    submitBtn.disabled = false;
  }
}

// Carregar e Exibir Custos
async function loadExpenses() {
  try {
    const data = await api.getExpenses();
    state.expenses = data.expenses;
    state.metrics = data.metrics;

    document.getElementById('costs-total').textContent = `R$ ${data.metrics.totalCosts.toFixed(2).replace('.', ',')}`;
    document.getElementById('costs-gross').textContent = `R$ ${data.metrics.grossRevenue.toFixed(2).replace('.', ',')}`;
    document.getElementById('costs-net').textContent = `R$ ${data.metrics.netProfit.toFixed(2).replace('.', ',')}`;
    document.getElementById('costs-fuel-pct').textContent = `${data.metrics.fuelPercentage}%`;

    const listEl = document.getElementById('expenses-list');
    listEl.innerHTML = '';

    const categoryIcons = {
      combustivel: 'local_gas_station',
      pedagio: 'toll',
      lavagem: 'local_car_wash',
      manutencao: 'build',
      alimentacao: 'restaurant'
    };

    data.expenses.forEach(exp => {
      const item = document.createElement('div');
      item.className = 'flex items-center justify-between p-3 rounded-xl bg-surface-subtle border border-surface-border';
      const icon = categoryIcons[exp.category] || 'receipt_long';
      
      item.innerHTML = `
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-lg bg-slate-800 flex items-center justify-center text-brand">
            <span class="material-symbols-outlined text-lg">${icon}</span>
          </div>
          <div>
            <p class="text-xs font-bold text-white">${escapeHtml(exp.title)}</p>
            <p class="text-[10px] text-slate-400">${escapeHtml(exp.date_time)} ${exp.notes ? '• ' + escapeHtml(exp.notes) : ''}</p>
          </div>
        </div>
        <span class="text-xs font-bold text-red-400">- R$ ${exp.amount.toFixed(2).replace('.', ',')}</span>
      `;
      listEl.appendChild(item);
    });
  } catch (err) {
    console.error('Erro ao buscar despesas:', err);
  }
}

function openExpenseModal() {
  const modal = document.getElementById('modal-expense');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

function closeExpenseModal() {
  const modal = document.getElementById('modal-expense');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

async function handleNewExpenseSubmit(event) {
  event.preventDefault();
  const category = document.getElementById('expense-cat').value;
  const title = document.getElementById('expense-title').value;
  const amount = document.getElementById('expense-amount').value;
  const notes = document.getElementById('expense-notes').value;

  try {
    const res = await api.addExpense({ category, title, amount, notes });
    if (res.success) {
      showToast('Despesa lançada com sucesso!');
      closeExpenseModal();
      document.getElementById('form-new-expense').reset();
      loadExpenses();
    }
  } catch (err) {
    showToast('Erro ao salvar despesa.');
  }
}

// Carregar Corridas e Tarifas
async function loadRidesAndRates() {
  try {
    // Recarrega o perfil pra pegar permissões atualizadas pelo admin
    const profileData = await api.getProfile();
    state.driver = profileData.driver;

    const data = await api.getRidesAndRates();
    state.rates = data.rates;
    state.rides = data.rides;

    if (data.rates) {
      document.getElementById('rate-km').value = data.rates.km_rate;
      document.getElementById('rate-minute').value = data.rates.minute_rate;
      document.getElementById('rate-base').value = data.rates.base_fare;
      document.getElementById('rate-min').value = data.rates.min_fare;
    }

    applyDriverPermissionsUI();
    calculateSimulation();
  } catch (err) {
    console.error('Erro ao buscar corridas:', err);
  }
}

// ---------------------------------------------------------------------------
// Histórico de viagens (filtro por data)
// ---------------------------------------------------------------------------
const TZ = 'America/Sao_Paulo';
const HISTORY_PAGE = 30;
const hist = { from: '', to: '', preset: '7d', status: 'completed', items: [], days: {}, offset: 0, loading: false };

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `R$ ${Number(n || 0).toFixed(2).replace('.', ',')}`;

// "Hoje" sempre no fuso de Fortaleza, não no relógio do aparelho (AAAA-MM-DD).
const todayStr = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
function addDays(day, delta) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
const formatDay = (day) => {
  const label = new Date(`${day}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  if (day === todayStr()) return `Hoje · ${label}`;
  if (day === addDays(todayStr(), -1)) return `Ontem · ${label}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
};
const formatMinutes = (min) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;

function historyRange(preset) {
  const today = todayStr();
  switch (preset) {
    case 'today': return [today, today];
    case 'yesterday': return [addDays(today, -1), addDays(today, -1)];
    case '30d': return [addDays(today, -29), today];
    case 'month': return [`${today.slice(0, 8)}01`, today];
    default: return [addDays(today, -6), today];
  }
}

function paintHistoryControls() {
  document.querySelectorAll('.history-chip').forEach((btn) => {
    const on = btn.dataset.preset === hist.preset;
    btn.className = 'history-chip shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border transition ' +
      (on ? 'bg-brand text-black border-brand' : 'bg-surface-card text-slate-300 border-surface-border hover:text-white');
  });
  document.querySelectorAll('.history-status').forEach((btn) => {
    const on = btn.dataset.status === hist.status;
    btn.className = 'history-status py-1.5 text-xs font-semibold rounded-lg transition ' +
      (on ? 'bg-brand text-black' : 'text-slate-400 hover:text-white');
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const from = document.getElementById('history-from');
  const to = document.getElementById('history-to');
  from.value = hist.from;
  to.value = hist.to;
  from.max = to.max = todayStr();
}

function setHistoryPreset(preset) {
  hist.preset = preset;
  [hist.from, hist.to] = historyRange(preset);
  loadHistory();
}

function applyHistoryDates() {
  const from = document.getElementById('history-from').value;
  const to = document.getElementById('history-to').value;
  if (!from || !to) return;
  hist.preset = '';
  hist.from = from;
  hist.to = to;
  loadHistory();
}

function setHistoryStatus(status) {
  hist.status = status;
  loadHistory();
}

async function loadHistory() {
  hist.offset = 0;
  hist.items = [];
  hist.days = {};
  await fetchHistoryPage(true);
}

async function loadMoreHistory() {
  await fetchHistoryPage(false);
}

async function fetchHistoryPage(reset) {
  if (hist.loading) return;
  hist.loading = true;
  paintHistoryControls();
  const errorEl = document.getElementById('history-error');
  errorEl.classList.add('hidden');
  try {
    const res = await api.getRideHistory({ from: hist.from, to: hist.to, status: hist.status, limit: HISTORY_PAGE, offset: hist.offset });
    if (res.error) {
      errorEl.textContent = res.error;
      errorEl.classList.remove('hidden');
      return;
    }
    hist.items = reset ? res.items : hist.items.concat(res.items);
    hist.offset = hist.items.length;
    hist.days = Object.fromEntries(res.days.map((d) => [d.day, d]));
    renderHistory(res);
  } finally {
    hist.loading = false;
  }
}

function renderHistory(res) {
  const s = res.summary;
  document.getElementById('history-earnings').textContent = money(s.earnings);
  document.getElementById('history-rides').textContent = s.rides;
  document.getElementById('history-average').textContent = money(s.average_fare);
  document.getElementById('history-km').textContent = `${s.km} km · ${formatMinutes(s.minutes)}`;
  const cancelledEl = document.getElementById('history-cancelled');
  cancelledEl.textContent = `${s.cancelled} corrida${s.cancelled === 1 ? '' : 's'} cancelada${s.cancelled === 1 ? '' : 's'} no período`;
  cancelledEl.classList.toggle('hidden', !s.cancelled);

  const listEl = document.getElementById('history-list');
  listEl.innerHTML = '';
  let currentDay = '';
  let group = null;
  for (const r of hist.items) {
    if (r.day !== currentDay) {
      currentDay = r.day;
      const totals = hist.days[r.day];
      group = document.createElement('div');
      group.className = 'space-y-2';
      group.innerHTML = `
        <div class="flex items-baseline justify-between px-1">
          <h3 class="text-xs font-bold text-white">${escapeHtml(formatDay(r.day))}</h3>
          <span class="text-[10px] text-slate-400">${totals ? `${totals.rides} corrida${totals.rides === 1 ? '' : 's'} · <strong class="text-brand">${money(totals.earnings)}</strong>` : ''}</span>
        </div>`;
      listEl.appendChild(group);
    }
    group.appendChild(historyCard(r));
  }

  document.getElementById('history-empty').classList.toggle('hidden', hist.items.length > 0);
  document.getElementById('history-more').classList.toggle('hidden', !res.hasMore);
}

function historyCard(r) {
  const cancelled = r.status === 'cancelled';
  const time = new Date(r.event_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
  const meta = [`${time}`, r.distance_km ? `${Number(r.distance_km).toFixed(1)} km` : '', r.duration_min ? `${r.duration_min} min` : ''].filter(Boolean).join(' · ');
  const item = document.createElement('div');
  item.className = 'p-3 rounded-xl bg-surface-subtle border border-surface-border space-y-1.5' + (cancelled ? ' opacity-70' : '');
  item.innerHTML = `
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 min-w-0">
        <span class="text-xs font-bold text-white truncate">${escapeHtml(r.passenger_name)}</span>
        ${cancelled ? '<span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-red-500/10 text-red-400 border border-red-500/30 shrink-0">Cancelada</span>' : ''}
      </div>
      <span class="text-xs font-extrabold ${cancelled ? 'text-slate-400 line-through' : 'text-brand'} shrink-0">${money(r.fare)}</span>
    </div>
    <div class="text-[10px] text-slate-400 flex flex-col gap-0.5">
      <div class="flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0"></span><span class="truncate">${escapeHtml(r.origin)}</span></div>
      <div class="flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-brand shrink-0"></span><span class="truncate">${escapeHtml(r.destination)}</span></div>
    </div>
    <p class="text-[10px] text-slate-500">${escapeHtml(meta)}</p>`;
  return item;
}

function openHistory() {
  if (!hist.from) [hist.from, hist.to] = historyRange(hist.preset);
  loadHistory();
}

// Vira o dia com o app aberto: busca os números de hoje de novo (zerados).
let lastSeenDay = todayStr();
function refreshOnNewDay() {
  const today = todayStr();
  if (today === lastSeenDay || !state.driver) return;
  lastSeenDay = today;
  loadInitialData();
  if (state.currentScreen === 'history') {
    hist.preset = hist.preset || '7d';
    if (hist.preset) [hist.from, hist.to] = historyRange(hist.preset);
    loadHistory();
  }
}
setInterval(refreshOnNewDay, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshOnNewDay(); });

// Salvar Tarifas
async function handleSaveRates(event) {
  event.preventDefault();
  const km_rate = document.getElementById('rate-km').value;
  const minute_rate = document.getElementById('rate-minute').value;
  const base_fare = document.getElementById('rate-base').value;
  const min_fare = document.getElementById('rate-min').value;

  try {
    const res = await api.updateRates({ km_rate, minute_rate, base_fare, min_fare });
    if (res.success) {
      state.rates = res.rates;
      showToast('Tarifas atualizadas com sucesso!');
      calculateSimulation();
    } else if (res.error) {
      showToast(res.error);
    }
  } catch (err) {
    showToast('Erro ao salvar tarifas.');
  }
}

// Calcular estimativa no simulador
function calculateSimulation() {
  const km = parseFloat(document.getElementById('sim-km')?.value) || 0;
  const min = parseInt(document.getElementById('sim-min')?.value) || 0;

  const base = parseFloat(document.getElementById('rate-base')?.value) || 6.50;
  const perKm = parseFloat(document.getElementById('rate-km')?.value) || 2.75;
  const perMin = parseFloat(document.getElementById('rate-minute')?.value) || 0.45;
  const minFare = parseFloat(document.getElementById('rate-min')?.value) || 15.00;

  let total = base + (km * perKm) + (min * perMin);
  if (total < minFare) total = minFare;

  const resultEl = document.getElementById('sim-result');
  if (resultEl) {
    resultEl.textContent = `R$ ${total.toFixed(2).replace('.', ',')}`;
  }
}

// Copiar Link Direto
function copyDirectLink() {
  const url = document.getElementById('direct-link-url').textContent;
  navigator.clipboard.writeText(url);
  const label = document.getElementById('btn-copy-label');
  label.textContent = 'Copiado!';
  showToast('Link particular copiado para a área de transferência!');
  setTimeout(() => { label.textContent = 'Copiar'; }, 2000);
}

// Compartilhar WhatsApp
function shareDirectLinkWhatsApp() {
  const url = document.getElementById('direct-link-url').textContent;
  const text = encodeURIComponent(`Olá! Agende sua viagem particular diretamente comigo com segurança e conforto: ${url}`);
  window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
}

// Enviar proposta de corrida simulada
function shareSimulatedQuote() {
  const km = document.getElementById('sim-km').value;
  const min = document.getElementById('sim-min').value;
  const val = document.getElementById('sim-result').textContent;
  const text = encodeURIComponent(`Olá! Seu orçamento para a corrida (${km} km / aprox. ${min} min) ficou em ${val}. Podemos agendar?`);
  window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
}

// Carregar e Exibir Perfil
async function loadProfile() {
  try {
    const data = await api.getProfile();
    state.vehicles = data.vehicles;
    renderProfileVehicles();
  } catch (err) {
    console.error('Erro ao carregar perfil:', err);
  }
}

function renderProfileVehicles() {
  const listEl = document.getElementById('profile-vehicles-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  state.vehicles.forEach(v => {
    const card = document.createElement('div');
    card.className = `p-3 rounded-xl border transition ${v.is_active ? 'bg-surface-subtle border-brand/40 shadow-sm shadow-brand/10' : 'bg-surface-card border-surface-border'}`;
    
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-lg ${v.is_active ? 'bg-brand/20 text-brand' : 'bg-slate-800 text-slate-400'} flex items-center justify-center">
            <span class="material-symbols-outlined text-base">directions_car</span>
          </div>
          <div>
            <p class="text-xs font-bold text-white">${v.model}</p>
            <p class="text-[10px] text-slate-400">${[v.plate, v.color, v.year, v.fuel_type].filter(Boolean).join(' • ')}</p>
          </div>
        </div>
        ${v.is_active 
          ? '<span class="text-[9px] text-brand bg-brand/10 border border-brand/30 px-2 py-0.5 rounded-full font-bold">ATIVO</span>' 
          : `<button onclick="activateVehicle(${v.id})" class="text-[10px] text-slate-300 hover:text-white bg-slate-800 border border-slate-700 px-2 py-1 rounded-lg">Ativar</button>`}
      </div>
    `;
    listEl.appendChild(card);
  });
}

async function activateVehicle(id) {
  try {
    const res = await api.activateVehicle(id);
    if (res.success) {
      showToast('Veículo principal ativado!');
      await loadProfile();
      updateCockpitUI();
    }
  } catch (err) {
    showToast('Erro ao ativar veículo.');
  }
}

// Carregar resumo real de corridas da semana (Cockpit)
async function loadWeekSummary() {
  try {
    const summary = await api.getWeekSummary();
    const countEl = document.getElementById('week-rides-count');
    const totalEl = document.getElementById('week-rides-total');
    if (countEl) countEl.textContent = summary.count;
    if (totalEl) totalEl.textContent = `R$ ${Number(summary.total).toFixed(2).replace('.', ',')}`;
  } catch (err) {
    console.error('Erro ao carregar resumo da semana:', err);
  }
}

// Modal de Registrar Corrida
function openRideModal() {
  const modal = document.getElementById('modal-ride');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

// Busca de endereço (OpenStreetMap/Nominatim, gratuito, sem chave de API —
// mesmo padrão já usado na busca de CEP) nos campos Origem/Destino do
// Registrar Corrida.
function setupAddressAutocomplete(inputId, suggestionsId) {
  const input = document.getElementById(inputId);
  const box = document.getElementById(suggestionsId);
  if (!input || !box) return;

  let debounceTimer = null;
  let currentController = null;

  function hideSuggestions() {
    box.classList.add('hidden');
    box.innerHTML = '';
  }

  function showMessage(text, isError) {
    box.innerHTML = `<p class="px-3 py-2 text-xs ${isError ? 'text-red-400' : 'text-slate-400'}">${text}</p>`;
    box.classList.remove('hidden');
  }

  async function search(query) {
    if (currentController) currentController.abort();
    currentController = new AbortController();

    // Feedback imediato — sem isso, entre digitar e a lista aparecer (ou dar
    // erro) a tela ficava muda, parecendo travada mesmo quando só é a espera
    // do debounce/rede.
    showMessage('Buscando endereço...', false);

    try {
      // viewbox+bounded restringe a busca ao Ceará (koren opera nessa região) —
      // sem isso o Nominatim trazia sugestão de qualquer lugar do Brasil.
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=0&limit=5&countrycodes=br&viewbox=-41.42,-2.78,-37.25,-7.86&bounded=1&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, { signal: currentController.signal });

      if (!res.ok) {
        showMessage('Erro ao buscar endereço — tenta de novo em alguns segundos.', true);
        return;
      }

      const results = await res.json();

      if (!results.length) {
        showMessage('Nenhum endereço encontrado. Tenta simplificar (ex: só o nome da rua e bairro).', false);
        return;
      }

      box.innerHTML = results.map((r, i) => `
        <button type="button" data-idx="${i}" class="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-surface-subtle border-b border-surface-border last:border-b-0 flex items-start gap-2">
          <span class="material-symbols-outlined text-brand text-sm mt-0.5 shrink-0">location_on</span>
          <span class="truncate">${escapeHtml(r.display_name)}</span>
        </button>
      `).join('');

      box.querySelectorAll('button[data-idx]').forEach(btn => {
        btn.onclick = () => {
          input.value = buildFinalAddress(query, results[Number(btn.dataset.idx)].display_name);
          hideSuggestions();
        };
      });

      box.classList.remove('hidden');
    } catch (err) {
      if (err.name === 'AbortError') return; // superada por uma busca mais nova, nada a mostrar
      console.error('Erro na busca de endereço:', err);
      showMessage('Erro ao buscar endereço — tenta de novo em alguns segundos.', true);
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const query = input.value.trim();
    if (query.length < 3) {
      hideSuggestions();
      return;
    }
    debounceTimer = setTimeout(() => search(query), 450);
  });

  input.addEventListener('blur', () => {
    // Delay pra permitir que o clique na sugestão registre antes do blur esconder a lista
    setTimeout(hideSuggestions, 150);
  });
}

function initRideAddressAutocomplete() {
  setupAddressAutocomplete('ride-origin', 'ride-origin-suggestions');
  setupAddressAutocomplete('ride-destination', 'ride-destination-suggestions');
}

function closeRideModal() {
  const modal = document.getElementById('modal-ride');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

async function handleNewRideSubmit(event) {
  event.preventDefault();
  const passenger_name = document.getElementById('ride-passenger-name').value;
  const passenger_phone = document.getElementById('ride-passenger-phone').value;
  const origin = document.getElementById('ride-origin').value;
  const destination = document.getElementById('ride-destination').value;
  const distance_km = document.getElementById('ride-distance').value;
  const duration_min = document.getElementById('ride-duration').value;
  const fare = document.getElementById('ride-fare').value;
  const notes = document.getElementById('ride-notes').value;

  try {
    const res = await api.addRide({
      passenger_name, passenger_phone, origin, destination, distance_km, duration_min, fare, notes
    });

    if (res.success) {
      showToast('Corrida registrada com sucesso!');
      closeRideModal();
      document.getElementById('form-new-ride').reset();
      loadWeekSummary();
      if (state.currentScreen === 'rides') loadRidesAndRates();
    } else if (res.error) {
      showToast(res.error);
    }
  } catch (err) {
    showToast('Erro ao registrar corrida.');
  }
}

// Logout
async function handleLogout() {
  await api.logout();
  state.driver = null;
  showToast('Você saiu da conta.');
  setTimeout(() => navigateTo('login'), 400);
}

// Direito de acesso (LGPD): baixar uma cópia de todos os próprios dados
async function handleExportData() {
  showToast('Preparando seus dados...');
  const res = await api.exportData();
  if (res.success) {
    showToast('Seus dados foram baixados!');
  } else {
    showToast(res.error || 'Erro ao baixar seus dados.');
  }
}

// Direito de exclusão (LGPD)
function openDeleteAccountModal() {
  document.getElementById('delete-account-confirm-input').value = '';
  const modal = document.getElementById('modal-delete-account');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

function closeDeleteAccountModal() {
  const modal = document.getElementById('modal-delete-account');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

async function handleConfirmDeleteAccount() {
  const confirmText = document.getElementById('delete-account-confirm-input').value.trim().toUpperCase();
  if (confirmText !== 'EXCLUIR') {
    showToast('Digite EXCLUIR pra confirmar.');
    return;
  }

  try {
    const res = await api.deleteAccount();
    if (res.success) {
      closeDeleteAccountModal();
      api.setToken(null);
      state.driver = null;
      showToast('Sua conta foi excluída.');
      setTimeout(() => navigateTo('login'), 600);
    } else {
      showToast(res.error || 'Erro ao excluir sua conta.');
    }
  } catch (err) {
    showToast('Erro ao excluir sua conta.');
  }
}

// Toast de feedback
function showToast(msg) {
  const toast = document.getElementById('toast');
  const msgEl = document.getElementById('toast-msg');
  if (toast && msgEl) {
    msgEl.textContent = msg;
    toast.classList.remove('opacity-0', '-translate-y-4');
    toast.classList.add('opacity-100', 'translate-y-0');
    setTimeout(() => {
      toast.classList.remove('opacity-100', 'translate-y-0');
      toast.classList.add('opacity-0', '-translate-y-4');
    }, 2800);
  }
}
