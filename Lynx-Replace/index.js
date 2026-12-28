require('dotenv').config();
const {
  Client,
  Events,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  REST,
  Routes,
  SlashCommandBuilder,
  MessageFlags
} = require('discord.js');
const axios = require('axios');
const crypto = require('crypto');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// Session login per user Discord (in-memory, hilang kalau bot restart)
const userSessions = new Map();

// Set DEBUG_REDFINGER=1 di .env untuk melihat respon mentah server Redfinger
const DEBUG = process.env.DEBUG_REDFINGER === '1';
const dbg = (...args) => { if (DEBUG) console.log('[DEBUG]', ...args); };

// Biar bot ga mati diam-diam kalau ada error yang lolos
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

// --- 1. SETUP SLASH COMMAND (/setup-panel) ---
const commands = [
  new SlashCommandBuilder()
    .setName('setup-panel')
    .setDescription('Tampilkan Panel Lynx Prem Redfinger')
].map(cmd => cmd.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

// FIX: pakai Events.ClientReady (aman di semua versi discord.js v14,
// 'clientReady' string mentah hanya jalan di v14.22+)
client.once(Events.ClientReady, async () => {
  console.log(`[Lynx-Prem] Bot berhasil online sebagai ${client.user.tag}`);
  try {
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
    console.log('[Lynx-Prem] Slash command /setup-panel terdaftar!');
  } catch (err) {
    console.error('Gagal register slash command:', err);
  }
});

// --- HELPER API REDFINGER ---
const REDFINGER_API = 'https://twplay.redfinger.com';
const REDFINGER_SECRET = '2018red8688RendfingerSxxd';
const REDFINGER_CLIENT = {
  lang: 'in', client: 'web', uuid: crypto.randomBytes(36).toString('base64url'),
  versionName: '2.69.10', versionCode: '200690010', languageType: 'in',
  sessionId: '', userId: '', serverNode: 'tw'
};

// !! Endpoint di bawah ini HARUS dicocokkan dengan yang asli.
// Buka web Redfinger -> F12 -> tab Network -> lakukan aksinya sekali,
// lalu salin path request-nya ke sini.
const ENDPOINTS = {
  replace: 'pad/changePadIdentity.json',
  redeem: 'activation/checkActivationCode.json',
  renew: 'activation/checkActivationCode.html'
};

function md5(value) {
  return crypto.createHash('md5').update(value).digest('hex');
}

function requestParams(data = {}, session = {}, extras = {}) {
  const params = { ...REDFINGER_CLIENT, sessionId: session.sessionId || '', userId: session.userId || '' };
  params.timestamp = String(Date.now());
  Object.assign(params, { userSource: 'web', medium: 'organic', campaign: 'organic', channelCode: 'web' });
  const values = { ...params, ...extras, ...data };
  const signText = Object.keys(values)
    .filter(key => values[key] !== '' && values[key] !== undefined && values[key] !== null)
    .sort().map(key => `${key}=${values[key]}`).join('&');
  params.sign = md5(signText + REDFINGER_SECRET);
  return params;
}

// FIX: Node.js butuh format PEM. Server Redfinger biasanya kirim key base64 polos
// (tanpa header BEGIN/END), itu bikin publicEncrypt error "unsupported / bad decode".
function toPem(rawKey) {
  if (rawKey.includes('BEGIN')) return rawKey;
  const body = rawKey.replace(/\s+/g, '').match(/.{1,64}/g).join('\n');
  return `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`;
}

function mergeCookies(...cookieHeaders) {
  const cookies = new Map();
  for (const header of cookieHeaders.flatMap(value => value ? value.split(';') : [])) {
    const separator = header.indexOf('=');
    if (separator > 0) cookies.set(header.slice(0, separator).trim(), header.slice(separator + 1).trim());
  }
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function redfingerRequest(path, data = {}, session = {}, aid) {
  const extras = aid ? { htjJsEnv: 'h5', htjApp: 'universe', htjAid: aid } : {};
  const params = requestParams(data, session, extras);
  Object.assign(params, extras);

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    'Server-Node': 'tw',
    'Api-Version': '200690010',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    Accept: 'application/json, text/plain, */*',
    Traceid: `h5.hw.${crypto.randomBytes(24).toString('base64url')}`,
    Origin: 'https://www.cloudemulator.net',
    Referer: 'https://www.cloudemulator.net/'
  };
  // FIX: jangan kirim header Authorization kosong
  if (session.userId && session.sessionId) headers.Authorization = `${session.userId} ${session.sessionId}`;
  if (session.cookie) headers.Cookie = session.cookie;

  const res = await axios.post(`${REDFINGER_API}${path}`, new URLSearchParams(data), {
    params, headers, timeout: 20000, validateStatus: () => true
  });

  dbg(path, '-> HTTP', res.status, (typeof res.data === 'string' ? res.data : JSON.stringify(res.data)).slice(0, 600));

  // FIX: kalau server balas HTML (Cloudflare / IP diblokir), kasih pesan jelas
  if (typeof res.data !== 'object' || res.data === null) {
    throw new Error(`Server membalas non-JSON (HTTP ${res.status}). Kemungkinan IP hosting/VPS diblokir Redfinger.`);
  }
  return res;
}

async function redfingerGet(path, data = {}, session = {}) {
  const params = requestParams(data, session);
  const headers = {
    'Server-Node': 'tw',
    'Api-Version': '200690010',
    Accept: 'application/json, text/plain, */*',
    Traceid: `h5.hw.${crypto.randomBytes(24).toString('base64url')}`,
    Origin: 'https://www.cloudemulator.net',
    Referer: 'https://www.cloudemulator.net/',
    ...(session.userId && session.sessionId ? { Authorization: `${session.userId} ${session.sessionId}` } : {}),
    ...(session.cookie ? { Cookie: session.cookie } : {})
  };
  const response = await axios.get(`${REDFINGER_API}${path}`, { params, headers, timeout: 20000, validateStatus: () => true });
  if (response.data?.resultCode !== 0) {
    throw new Error(response.data?.resultMsg || `Gagal mengambil daftar device (HTTP ${response.status}).`);
  }
  return response.data.resultInfo;
}

async function resolvePadIds(value, session) {
  const input = value.split(',').map(id => id.trim()).filter(Boolean);
  if (!input.length) throw new Error('Masukkan VM ID atau padId Cloud Phone.');
  if (input.every(id => /^\d+$/.test(id))) return input.join(',');

  const devices = await getPadDevices(session);
  const padIds = input.map(identifier => {
    const device = devices.find(item => [item.padCode, item.virtualIdcCode, item.vmId].includes(identifier));
    if (!device?.padId) throw new Error(`VM ID ${identifier} tidak ditemukan pada akun ini.`);
    return String(device.padId);
  });
  return padIds.join(',');
}

async function getPadDevices(session) {
  const result = await redfingerGet('/osfingerlogin/pad/v2/getPadList.html', { pageNum: 1, pageSize: 100 }, session);
  return result?.padList || result?.list || result?.rows || [];
}

function deviceSelectRow(devices, customId) {
  const options = devices.slice(0, 25).map(device => ({
    label: String(device.padCode || device.padName || device.userPadName || device.padId).slice(0, 100),
    value: String(customId === 'select_renew_device' ? device.padCode : device.padId),
    description: String(device.padName || device.userPadName || device.virtualIdcCode || 'Cloud Phone').slice(0, 100)
  }));
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder('Pilih Cloud Phone')
      .addOptions(options)
  );
}

async function loginRedfinger(email, password) {
  // Langkah 1: ambil RSA key + signKey
  const keyResponse = await redfingerRequest('/osfingerlogin/user/getKey.html', { userName: email });
  const key = keyResponse.data?.resultInfo;
  if (keyResponse.data?.resultCode !== 0 || !key?.rsaPubKey) {
    throw new Error(keyResponse.data?.resultMsg || `Gagal mengambil kunci login (resultCode: ${keyResponse.data?.resultCode}).`);
  }

  // Langkah 2: enkripsi password (FIX: key dijadikan PEM dulu)
  let encryptedPassword;
  try {
    encryptedPassword = crypto.publicEncrypt(
      { key: toPem(key.rsaPubKey), padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({ userPwd: password, timestamp: String(Date.now()) }))
    ).toString('base64');
  } catch (e) {
    throw new Error(`Enkripsi password gagal: ${e.message}`);
  }

  const token = md5(md5(`${key.userId}##${password}`) + key.signKey);
  const cookie = keyResponse.headers['set-cookie']?.map(c => c.split(';')[0]).join('; ');

  // Langkah 3: login
  const response = await redfingerRequest('/osfingerlogin/user/v2/getUser.html', {
    userName: email, token, deviceLockCode: '', externalCode: '',
    newUserPwd: encryptedPassword, rsaPubKeyMd5: md5(key.rsaPubKey)
  }, { cookie }, '200013');

  if (response.data?.resultCode !== 0) {
    throw new Error(response.data?.resultMsg || `Email atau password salah (resultCode: ${response.data?.resultCode}).`);
  }

  const info = response.data.resultInfo || {};
  const sessionId = info.sessionId || info.session || info.sessionID ||
    response.data.sessionId || response.data.session || response.headers['session-id'];
  if (!sessionId) {
    console.error('[Login] Field resultInfo yang diterima:', Object.keys(info));
    throw new Error('Session ID tidak diterima server.');
  }
  const loginCookie = response.headers['set-cookie']?.map(c => c.split(';')[0]).join('; ');
  const mergedCookie = mergeCookies(cookie, loginCookie);
  if (!sessionId || !info.userId && !key.userId) {
    throw new Error('Server tidak mengembalikan kredensial sesi yang lengkap.');
  }
  return {
    userId: String(info.userId || key.userId),
    sessionId,
    cookie: mergedCookie
  };
}

async function callRedfingerAPI(endpoint, payloadData, session) {
  const response = await redfingerRequest(`/osfingerauth/${endpoint}`, payloadData, session);
  if (response.data?.resultCode && response.data.resultCode !== 0) {
    throw new Error(response.data.resultMsg || `Permintaan API gagal (resultCode: ${response.data.resultCode}).`);
  }
  return response.data;
}

// --- 2. HANDLER INTERAKSI ---
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    await handleInteraction(interaction);
  } catch (err) {
    console.error('[Interaction Error]:', err);
    const msg = { content: '❌ Terjadi error internal di bot.', flags: MessageFlags.Ephemeral };
    try {
      if (interaction.deferred || interaction.replied) await interaction.editReply({ content: msg.content });
      else await interaction.reply(msg);
    } catch { /* interaction sudah expired, abaikan */ }
  }
});

async function handleInteraction(interaction) {
  // A. COMMAND /setup-panel
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === 'setup-panel') {
      const mainEmbed = new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle('📊 LYNX PREM REDFINGER')
        .setDescription(
          `\`\`\`\n       PANEL KELOLA REDFINGER MEMBER\n\`\`\`\n` +
          `Silahkan **Login** dengan Email & Password Redfinger kamu sebelum menggunakan fitur panel!\n\n` +
          `--------------------------------------------------\n` +
          `🔐 **Login Akun** — Masukkan Email & Password Redfinger\n` +
          `🔄 **Replace Device** — Ganti device ke server/Android baru\n` +
          `🎁 **Redeem Code** — Tukar code voucher Redfinger\n` +
          `⏳ **Perpanjang Durasi** — Tambah waktu device pakai code\n` +
          `👤 **Cek Akun Saya** — Lihat status akun terhubung\n` +
          `--------------------------------------------------`
        )
        .setFooter({ text: 'LYNX PREM • Redfinger Auto Management' });

      const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('btn_login').setLabel('Login Akun').setEmoji('🔐').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('btn_profile').setLabel('Cek Akun Saya').setEmoji('👤').setStyle(ButtonStyle.Secondary)
      );

      const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('btn_replace').setLabel('Replace Device').setEmoji('🔄').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('btn_redeem').setLabel('Redeem Code').setEmoji('🎁').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('btn_perpanjang').setLabel('Perpanjang Durasi').setEmoji('⏳').setStyle(ButtonStyle.Primary)
      );

      await interaction.reply({ content: 'Panel Lynx Prem berhasil dikirim!', flags: MessageFlags.Ephemeral });
      await interaction.channel.send({ embeds: [mainEmbed], components: [row1, row2] });
    }
    return;
  }

  // B. HANDLER TOMBOL
  if (interaction.isButton()) {
    const discordId = interaction.user.id;
    const session = userSessions.get(discordId);

    // 1. TOMBOL LOGIN
    if (interaction.customId === 'btn_login') {
      const modal = new ModalBuilder().setCustomId('modal_login').setTitle('Login Akun Redfinger');

      const emailInput = new TextInputBuilder()
        .setCustomId('input_email')
        .setLabel('Email Akun Redfinger')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('contoh@gmail.com')
        .setRequired(true);

      const passwordInput = new TextInputBuilder()
        .setCustomId('input_password')
        .setLabel('Password Redfinger')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Masukkan password akun kamu')
        .setRequired(true);

      modal.addComponents(
        new ActionRowBuilder().addComponents(emailInput),
        new ActionRowBuilder().addComponents(passwordInput)
      );
      return interaction.showModal(modal);
    }

    // 2. TOMBOL CEK AKUN SAYA
    if (interaction.customId === 'btn_profile') {
      if (!session) {
        return interaction.reply({
          content: '❌ Kamu belum Login! Klik tombol **🔐 Login Akun** terlebih dahulu.',
          flags: MessageFlags.Ephemeral
        });
      }

      return interaction.reply({
        content: `👤 **Detail Akun Terhubung:**\n` +
                 `- **Email:** \`${session.email}\`\n` +
                 `- **User ID:** \`${session.userId || 'Terdeteksi'}\`\n` +
                 `- **Session ID:** \`${session.sessionId ? session.sessionId.substring(0, 10) + '...' : 'Aktif'}\`\n` +
                 `- **Status:** \`TERHUBUNG ✅\``,
        flags: MessageFlags.Ephemeral
      });
    }

    // PROTEKSI FITUR (WAJIB LOGIN DULU)
    if (!session) {
      return interaction.reply({
        content: '⚠️ **Akses Ditolak!** Kamu harus **Login** terlebih dahulu menggunakan Email & Password Redfinger kamu.',
        flags: MessageFlags.Ephemeral
      });
    }

    // 3. FITUR REPLACE DEVICE
    if (interaction.customId === 'btn_replace') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const devices = await getPadDevices(session);
        if (!devices.length) throw new Error('Tidak ada Cloud Phone aktif pada akun ini.');
        return interaction.editReply({ content: 'Pilih Cloud Phone yang ingin diganti:', components: [deviceSelectRow(devices, 'select_replace_device')] });
      } catch (err) {
        return interaction.editReply({ content: `❌ Gagal mengambil daftar device: ${err.message}` });
      }
    }

    // 4. FITUR REDEEM CODE
    if (interaction.customId === 'btn_redeem') {
      const modal = new ModalBuilder().setCustomId('modal_redeem').setTitle('Redeem Code Voucher');
      const codeInput = new TextInputBuilder()
        .setCustomId('input_code')
        .setLabel('Kode Voucher')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Masukkan Kode Voucher Redfinger')
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(codeInput));
      return interaction.showModal(modal);
    }

    // 5. FITUR PERPANJANG DURASI
    if (interaction.customId === 'btn_perpanjang') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const devices = await getPadDevices(session);
        if (!devices.length) throw new Error('Tidak ada Cloud Phone aktif pada akun ini.');
        return interaction.editReply({ content: 'Pilih Cloud Phone yang ingin diperpanjang:', components: [deviceSelectRow(devices, 'select_renew_device')] });
      } catch (err) {
        return interaction.editReply({ content: `❌ Gagal mengambil daftar device: ${err.message}` });
      }
    }
    return;
  }

  // D. PILIH DEVICE DARI DROPDOWN
  if (interaction.isStringSelectMenu()) {
    const discordId = interaction.user.id;
    const session = userSessions.get(discordId);
    if (!session) return interaction.reply({ content: '❌ Sesi login kamu sudah habis. Login ulang.', flags: MessageFlags.Ephemeral });

    const padId = interaction.values[0];
    if (interaction.customId === 'select_replace_device') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const result = await callRedfingerAPI(ENDPOINTS.replace, { padIds: padId, appOpType: '0' }, session);
        return interaction.editReply({ content: `🔄 **Replace berhasil:** ${result.resultMsg || result.msg || 'Permintaan diproses.'}` });
      } catch (err) {
        return interaction.editReply({ content: `❌ **Replace gagal:** ${err.message}` });
      }
    }

    if (interaction.customId === 'select_renew_device') {
      session.pendingRenewPadCode = padId;
      const codeInput = new TextInputBuilder()
        .setCustomId('input_code')
        .setLabel('Kode Voucher Perpanjang')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Masukkan kode voucher')
        .setRequired(true);
      const modal = new ModalBuilder().setCustomId('modal_perpanjang').setTitle('Perpanjang Durasi Device');
      modal.addComponents(new ActionRowBuilder().addComponents(codeInput));
      return interaction.showModal(modal);
    }
  }

  // C. HANDLER SUBMIT MODAL
  if (interaction.isModalSubmit()) {
    const discordId = interaction.user.id;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // 1. PROSES SUBMIT LOGIN
    if (interaction.customId === 'modal_login') {
      const email = interaction.fields.getTextInputValue('input_email').trim();
      const password = interaction.fields.getTextInputValue('input_password');

      try {
        await interaction.editReply({ content: '⏳ **Memproses Login...** Menghubungkan ke API Redfinger.' });
        const auth = await loginRedfinger(email, password);
        userSessions.set(discordId, { email, ...auth });
        return interaction.editReply({
          content: `✅ **Login Berhasil!** Akun \`${email}\` telah terhubung ke bot.`
        });
      } catch (err) {
        console.error('[Error API Login]:', err.message);
        return interaction.editReply({
          content: `❌ **Login Gagal:** ${err.message || 'Email atau Password salah.'}`
        });
      }
    }

    // 2. FITUR LAIN (PAKAI SESSION MEMBER)
    const session = userSessions.get(discordId);
    if (!session) {
      return interaction.editReply({ content: '❌ Sesi login kamu tidak ditemukan. Silahkan Login kembali!' });
    }

    try {
      if (interaction.customId === 'modal_replace') {
        const inputId = interaction.fields.getTextInputValue('input_device_id').trim();
        const deviceId = await resolvePadIds(inputId, session);
        const res = await callRedfingerAPI(ENDPOINTS.replace, {
          padIds: deviceId,
          appOpType: '0'
        }, session);
        return interaction.editReply({
          content: `🔄 **[Replace Device \`${deviceId}\`]:**\nRespon Server: ${res.resultMsg || res.msg || res.message || 'Proses ganti device selesai.'}`
        });
      }

      if (interaction.customId === 'modal_redeem') {
        const code = interaction.fields.getTextInputValue('input_code').trim();
        const res = await callRedfingerAPI(ENDPOINTS.redeem, { code, bizType: '0' }, session);
        return interaction.editReply({
          content: `🎁 **[Redeem Code \`${code}\`]:**\nRespon Server: ${res.resultMsg || res.msg || res.message || 'Proses redeem selesai.'}`
        });
      }

      if (interaction.customId === 'modal_perpanjang') {
        const code = interaction.fields.getTextInputValue('input_code').trim();
        const padCode = session.pendingRenewPadCode;
        if (!padCode) throw new Error('Cloud Phone belum dipilih.');
        const res = await callRedfingerAPI(ENDPOINTS.renew, { code, padCode, bizType: '1' }, session);
        delete session.pendingRenewPadCode;
        return interaction.editReply({
          content: `⏳ **[Perpanjang Device \`${padCode}\`]:**\nRespon Server: ${res.resultMsg || res.msg || res.message || 'Proses perpanjang durasi selesai.'}`
        });
      }
    } catch (err) {
      console.error('[Error Fitur Execution]:', err.message);
      // FIX: tampilkan pesan error asli, bukan pesan generik yang menyesatkan
      return interaction.editReply({
        content: `❌ **Error:** ${err.message}\n\nKalau sesi habis, tekan **Login Akun** ulang.`
      });
    }
  }
}

client.login(process.env.DISCORD_TOKEN);