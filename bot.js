/**
 * Nexora Bot — بوت ديسكورد + خادم ويب لإدارة الموقع
 *
 * الأقسام:
 *  1. الإعدادات والثوابت
 *  2. الحالة والتخزين الدائم (data.json)
 *  3. التوكنات (الفريدة + توكن الزوار) والحظر وتحديد المحاولات
 *  4. الإحصائيات
 *  5. التحديثات والإشعارات والجدولة
 *  6. أدوات الواجهة (Embeds) والصلاحيات
 *  7. أوامر ديسكورد
 *  8. خادم الويب (API)
 *  9. التشغيل والإيقاف
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const {
    Client,
    GatewayIntentBits,
    EmbedBuilder,
    AttachmentBuilder,
    PermissionsBitField,
    Partials,
} = require('discord.js');
/* ========================================================================
 * 1. الإعدادات والثوابت
 * ====================================================================== */
// المنفذ: 3000 (نفس منفذ النطاق العام للخدمة). يمكن تغييره بالمتغير BOT_PORT.
const PORT = Number(process.env.BOT_PORT) || 3000;
// القناة الافتراضية لإرسال الإعلانات (تتغير بالأمر !قناة)
let activeChannelId = process.env.CHANNEL_ID || '1578874628061921413';
// معرف المطور: يملك كل الصلاحيات حتى لو لم يكن مسؤولاً
const DEVELOPER_ID = process.env.DEVELOPER_ID || '';
// كلمة مرور المطور (تُضاف في متغيرات Railway)
let developerPassword = process.env.DEVELOPER_PASSWORD || '';
// مجلد البيانات. على Railway يجب ربط Volume بهذا المسار لكي تبقى البيانات بعد إعادة النشر
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'data.json');
// أصول المواقع المسموح لها باستخدام الكوكيز (مفصولة بفاصلة)، مثال: https://mysite.com
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY_MS = 24 * HOUR;
const MAX_TOKEN_MINUTES = 525600; // سنة
const MAX_TOKEN_USES = 100000;
const USER_TOKEN_TTL_MS = DAY_MS; // مدة توكن !توكني
const GUEST_TOKEN_TTL_MS = Number(process.env.GUEST_TOKEN_TTL_MS) || HOUR;
const EXPIRED_KEEP_MS = DAY_MS; // نحتفظ بالتوكن المنتهي يوماً لنعرض رسالة "منتهي" بدل "غير صالح"
const COOKIE_NAME = 'nexora_session';
const COOKIE_MAX_AGE_MS = 30 * DAY_MS;
const STATS_RETENTION_DAYS = 90;
// تحديد المحاولات: 5 محاولات خاطئة خلال 10 دقائق = حظر IP لمدة 15 دقيقة
const RATE_MAX_FAILS = 5;
const RATE_WINDOW_MS = 10 * MINUTE;
const RATE_BLOCK_MS = 15 * MINUTE;
// الطبقة الأمنية الثانية: حد الطلبات العام، التنبيهات، وسجل المحاولات
const FLOOD_MAX_REQUESTS = 60; // طلب في الدقيقة لكل IP
const FLOOD_WINDOW_MS = MINUTE;
const ALERT_FAILS_PER_MINUTE = 10; // أكثر من 10 محاولات فاشلة في دقيقة = تنبيه
const ALERT_COOLDOWN_MS = 5 * MINUTE; // أقل فاصل بين تنبيهين متشابهين
const INTRUSION_FILE = path.join(DATA_DIR, 'intrusions.log');
const INTRUSION_MAX_BYTES = 5 * 1024 * 1024;
const startedAt = Date.now();
/* ========================================================================
 * 2. الحالة والتخزين الدائم
 * ====================================================================== */
// التوكنات الفريدة: token -> { expiresAt (ms | null), ownerId, maxUses (رقم | null), uses, createdAt }
const validTokens = new Map();
// المحظورون: userId -> { at, by }
const blacklist = new Map();
// الإحصائيات
const stats = {
    totalVisits: 0,
    totalSearches: 0,
    days: {}, // 'YYYY-MM-DD' -> { visits, searches, uniques:Set }
    uniqueUsers: new Set(), // بصمات مجهولة (hash) للزوار
};
// حالة التحديث الحالي (يقرأها الموقع من /api/check-update)
const state = {
    hasUpdate: false,
    url: '',
    features: '',
    updateId: '',
    publishedAt: 0,
    notice: null, // إشعار بدون شاشة إجبارية: { id, text, at }
};
// تحديث مجدول: { runAt, url, features, by } أو null
let scheduledUpdate = null;
// سر لتوقيع الكوكيز وإخفاء بصمات الزوار
let secret = crypto.randomBytes(32).toString('hex');
let lastPing = Date.now();
let pingAlertSent = false;
/** مفتاح اليوم الحالي (UTC) */
function dayKey(ts = Date.now()) {
    return new Date(ts).toISOString().slice(0, 10);
}
function getDay(key = dayKey()) {
    if (!stats.days[key]) stats.days[key] = { visits: 0, searches: 0, uniques: new Set() };
    return stats.days[key];
}
/** تحويل الحالة إلى كائن JSON (includeSecret=false للنسخ الاحتياطي) */
function serialize(includeSecret) {
    const days = {};
    for (const [k, d] of Object.entries(stats.days)) {
        days[k] = { visits: d.visits, searches: d.searches, uniques: [...d.uniques] };
    }
    const data = {
        version: 1,
        savedAt: new Date().toISOString(),
        tokens: [...validTokens].map(([token, t]) => ({ token, ...t })),
        blacklist: [...blacklist].map(([id, b]) => ({ id, ...b })),
        stats: {
            totalVisits: stats.totalVisits,
            totalSearches: stats.totalSearches,
            days,
            uniqueUsers: [...stats.uniqueUsers],
        },
        state: { ...state },
        scheduledUpdate,
        activeChannelId,
    };
    if (includeSecret) data.secret = secret;
    return data;
}
/** حفظ فوري (كتابة ذرّية: ملف مؤقت ثم إعادة تسمية) */
function saveNow() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const tmp = `${DATA_FILE}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(serialize(true)));
        fs.renameSync(tmp, DATA_FILE);
    } catch (err) {
        console.error('تعذر حفظ البيانات:', err.message);
    }
}
let saveTimer = null;
/** حفظ مؤجل لتقليل عدد الكتابات */
function saveSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveNow();
    }, 2000);
}
/** تحميل البيانات المحفوظة عند التشغيل */
function loadData() {
    try {
        if (!fs.existsSync(DATA_FILE)) return;
        const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        if (d.secret) secret = d.secret;
        for (const t of d.tokens || []) {
            validTokens.set(t.token, {
                expiresAt: t.expiresAt ?? null,
                ownerId: t.ownerId || null,
                maxUses: t.maxUses ?? null,
                uses: t.uses || 0,
                boundTo: t.boundTo || null,
                createdAt: t.createdAt || Date.now(),
            });
        }
        for (const b of d.blacklist || []) blacklist.set(b.id, { at: b.at, by: b.by });
        if (d.stats) {
            stats.totalVisits = d.stats.totalVisits || 0;
            stats.totalSearches = d.stats.totalSearches || 0;
            for (const [k, v] of Object.entries(d.stats.days || {})) {
                stats.days[k] = { visits: v.visits || 0, searches: v.searches || 0, uniques: new Set(v.uniques || []) };
            }
            stats.uniqueUsers = new Set(d.stats.uniqueUsers || []);
        }
        if (d.state) Object.assign(state, d.state);
        if (d.scheduledUpdate) scheduledUpdate = d.scheduledUpdate;
        if (d.activeChannelId && !process.env.CHANNEL_ID) activeChannelId = d.activeChannelId;
        console.log(`📂 تم تحميل البيانات: ${validTokens.size} توكن، ${blacklist.size} محظور.`);
    } catch (err) {
        console.error('تعذر تحميل البيانات (سيبدأ البوت بحالة فارغة):', err.message);
    }
}
/* ========================================================================
 * 3. التوكنات والحظر وتحديد المحاولات
 * ====================================================================== */
// توكن الزوار: يتغير تلقائياً كل ساعة (في الذاكرة فقط)
let currentGuestToken = '';
let guestTokenExpires = 0;
let guestTimer = null;
function randomBlock() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (const b of crypto.randomBytes(4)) out += chars[b % chars.length];
    return out;
}
/** يولّد توكناً فريداً غير مستخدم بالصيغة prefix-XXXX-XXXX */
function uniqueToken(prefix = 'NX') {
    let token;
    do {
        token = `${prefix}-${randomBlock()}-${randomBlock()}`;
    } while (validTokens.has(token) || token === currentGuestToken);
    return token;
}
/** يولّد توكن زوار جديد ويعيد جدولة المؤقت ليبقى صالحاً مدته الكاملة */
function rotateGuestToken() {
    currentGuestToken = uniqueToken('GUEST');
    guestTokenExpires = Date.now() + GUEST_TOKEN_TTL_MS;
    clearTimeout(guestTimer);
    guestTimer = setTimeout(rotateGuestToken, GUEST_TOKEN_TTL_MS);
    console.log('🔄 تم توليد توكن زوار جديد.');
}
// رسائل الأخطاء الواضحة (تُرسل للموقع)
const REASON_MESSAGES = {
    invalid: 'التوكن غير صحيح.',
    expired: 'انتهت صلاحية هذا التوكن.',
    exhausted: 'استُهلكت جميع استخدامات هذا التوكن.',
    blocked: 'هذا الحساب محظور من استخدام التوكنات.',
    bound: 'هذا التوكن مرتبط بجهاز آخر ولا يمكن استخدامه من هنا.',
    rate_limited: 'محاولات خاطئة كثيرة. حاول مرة أخرى لاحقاً.',
};
/**
 * يفحص توكناً: يعيد { ok:true, entry, expiresAt, remainingUses } أو { ok:false, reason }
 * entry = null لتوكن الزوار (استخدامات غير محدودة)
 */
function checkToken(token, binding) {
    if (!token || typeof token !== 'string') return { ok: false, reason: 'invalid' };
    const now = Date.now();
    if (currentGuestToken && token === currentGuestToken) {
        if (guestTokenExpires <= now) return { ok: false, reason: 'expired' };
        return { ok: true, entry: null, expiresAt: guestTokenExpires, remainingUses: null };
    }
    const t = validTokens.get(token);
    if (!t) return { ok: false, reason: 'invalid' };
    if (t.ownerId && blacklist.has(t.ownerId)) return { ok: false, reason: 'blocked' };
    if (t.expiresAt !== null && t.expiresAt <= now) return { ok: false, reason: 'expired' };
    if (t.maxUses !== null && t.uses >= t.maxUses) return { ok: false, reason: 'exhausted' };
    // ربط التوكن بالجهاز: أول استخدام ناجح يربطه، وأي جهاز آخر يُرفض
    if (binding) {
        if (t.boundTo && t.boundTo !== binding) return { ok: false, reason: 'bound' };
        if (!t.boundTo) {
            t.boundTo = binding;
            saveSoon();
        }
    }
    return {
        ok: true,
        entry: t,
        expiresAt: t.expiresAt,
        remainingUses: t.maxUses === null ? null : t.maxUses - t.uses,
    };
}
/** هل التوكن فعّال الآن (لم ينتهِ ولم يُستهلك)؟ */
function isActive(t) {
    const now = Date.now();
    if (t.ownerId && blacklist.has(t.ownerId)) return false;
    if (t.expiresAt !== null && t.expiresAt <= now) return false;
    if (t.maxUses !== null && t.uses >= t.maxUses) return false;
    return true;
}
function activeTokenCount() {
    let n = 0;
    for (const t of validTokens.values()) if (isActive(t)) n++;
    return n;
}
/** حذف التوكنات المنتهية. all=true يحذف كل المنتهي، وإلا ما مضى على انتهائه أكثر من يوم */
function pruneTokens(all = false) {
    const now = Date.now();
    let removed = 0;
    for (const [token, t] of validTokens) {
        const expired = t.expiresAt !== null && t.expiresAt <= now;
        const exhausted = t.maxUses !== null && t.uses >= t.maxUses;
        const old = expired && now - t.expiresAt > EXPIRED_KEEP_MS;
        if ((all && (expired || exhausted)) || old) {
            validTokens.delete(token);
            removed++;
        }
    }
    if (removed) saveSoon();
    return removed;
}
// --- تحديد المحاولات الخاطئة لكل IP ---
const attempts = new Map(); // ip -> { count, first, blockedUntil }
function rateStatus(ip) {
    const a = attempts.get(ip);
    if (a && a.blockedUntil > Date.now()) {
        return { blocked: true, retryAfter: Math.ceil((a.blockedUntil - Date.now()) / 1000) };
    }
    return { blocked: false };
}
function recordFailure(ip) {
    const now = Date.now();
    let a = attempts.get(ip);
    if (!a || now - a.first > RATE_WINDOW_MS) a = { count: 0, first: now, blockedUntil: 0 };
    a.count++;
    let newlyBlocked = false;
    if (a.count >= RATE_MAX_FAILS) {
        a.blockedUntil = now + RATE_BLOCK_MS;
        a.count = 0;
        a.first = now;
        newlyBlocked = true;
    }
    attempts.set(ip, a);
    return newlyBlocked;
}
function recordSuccess(ip) {
    attempts.delete(ip);
}
/* ========================================================================
 * 3.5 الطبقة الأمنية الثانية: ربط التوكن بالجهاز، حد الطلبات العام،
 *     سجل المحاولات، والتنبيهات
 * ====================================================================== */
// --- حد الطلبات العام لكل IP (الحماية من الإغراق) ---
const floods = new Map(); // ip -> { count, start, logged }
function floodCheck(ip) {
    const now = Date.now();
    let f = floods.get(ip);
    if (!f || now - f.start >= FLOOD_WINDOW_MS) f = { count: 0, start: now, logged: false };
    f.count++;
    floods.set(ip, f);
    if (f.count <= FLOOD_MAX_REQUESTS) return { ok: true };
    return { ok: false, retryAfter: Math.max(1, Math.ceil((f.start + FLOOD_WINDOW_MS - now) / 1000)), first: !f.logged, mark: () => (f.logged = true) };
}
// --- ربط التوكن ---
/** معرّف الجهاز من ?device= أو ترويسة X-Device-Id، وإلا نستخدم IP. نخزّن بصمة مجزّأة فقط */
function requestBinding(req) {
    let device = '';
    try {
        device = new URL(req.url, 'http://localhost').searchParams.get('device') || '';
    } catch {}
    device = String(device || req.headers['x-device-id'] || '').trim();
    const key = /^[A-Za-z0-9_-]{8,64}$/.test(device) ? `d:${device}` : `ip:${clientIp(req)}`;
    return crypto.createHash('sha256').update(`${secret}|bind|${key}`).digest('hex').slice(0, 24);
}
// --- سجل المحاولات المشبوهة ---
const recentIntrusions = []; // آخر 50 حدثاً للأمر !الامان
const failTimes = []; // أوقات المحاولات الفاشلة (لتنبيه الـ 10 في الدقيقة)
const alertCooldowns = new Map(); // مفتاح التنبيه -> آخر وقت
/** يُخفي وسط التوكن الحقيقي كي لا تُخزَّن توكنات صالحة كاملة في السجل */
function maskToken(token, real) {
    const t = String(token || '').slice(0, 64);
    if (!real || t.length < 8) return t;
    return `${t.slice(0, 5)}****${t.slice(-2)}`;
}
/** يكتب حدثاً في intrusions.log (JSON لكل سطر) مع تدوير الملف عند تجاوز الحجم */
function logIntrusion(ev) {
    const entry = { time: new Date().toISOString(), ...ev };
    recentIntrusions.push(entry);
    if (recentIntrusions.length > 50) recentIntrusions.shift();
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        if (fs.existsSync(INTRUSION_FILE) && fs.statSync(INTRUSION_FILE).size > INTRUSION_MAX_BYTES) {
            fs.renameSync(INTRUSION_FILE, `${INTRUSION_FILE}.1`);
        }
        fs.appendFileSync(INTRUSION_FILE, JSON.stringify(entry) + '\n');
    } catch (err) {
        console.error('تعذر كتابة سجل الاختراق:', err.message);
    }
    console.warn(`🛡️ ${entry.type} ${entry.ip || entry.userId || ''} ${entry.reason || ''}`);
}
/** يرسل تنبيهاً في قناة التحديثات (مع فاصل زمني لمنع الإزعاج) */
async function alertChannel(key, e) {
    const now = Date.now();
    if (now - (alertCooldowns.get(key) || 0) < ALERT_COOLDOWN_MS) return;
    alertCooldowns.set(key, now);
    try {
        const channel = await getChannel();
        if (channel) await channel.send({ embeds: [e] });
    } catch (err) {
        console.error('تعذر إرسال التنبيه:', err.message);
    }
}
/** تنبيه المطور في الخاص (DEVELOPER_ID)، وإن لم يُضبط أو أغلق خاصه يُرسل في القناة */
async function alertDeveloper(key, e) {
    const now = Date.now();
    if (now - (alertCooldowns.get(key) || 0) < 60 * 1000) return;
    alertCooldowns.set(key, now);
    try {
        if (DEVELOPER_ID) {
            const dev = await client.users.fetch(DEVELOPER_ID);
            await dev.send({ embeds: [e] });
            return;
        }
    } catch (err) {
        console.error('تعذر تنبيه المطور في الخاص:', err.message);
    }
    try {
        const channel = await getChannel();
        if (channel) await channel.send({ embeds: [e] });
    } catch {}
}
/** يسجل محاولة دخول فاشلة، ويُنبّه إذا تجاوزت 10 محاولات في دقيقة */
function recordFailedLogin(ip, token, reason, real) {
    logIntrusion({ type: 'failed_login', ip, reason, token: maskToken(token, real) });
    const now = Date.now();
    failTimes.push(now);
    while (failTimes.length && now - failTimes[0] > MINUTE) failTimes.shift();
    if (failTimes.length > ALERT_FAILS_PER_MINUTE) {
        alertChannel('fails', embed('error', '🚨 تنبيه أمني: محاولات دخول فاشلة', `سُجلت **${failTimes.length}** محاولة فاشلة خلال آخر دقيقة.`, [
            ['آخر IP', ip],
            ['السبب', reason],
            ['السجل', 'الأمر !الامان يعرض آخر الأحداث'],
        ]));
    }
}
/* ========================================================================
 * 4. الإحصائيات
 * ====================================================================== */
/** بصمة مجهولة للزائر (لا نخزن عنوان IP نفسه) */
function visitorHash(ip) {
    return crypto.createHash('sha256').update(secret + ip).digest('hex').slice(0, 16);
}
function recordVisit(ip) {
    const day = getDay();
    day.visits++;
    stats.totalVisits++;
    const h = visitorHash(ip);
    day.uniques.add(h);
    if (stats.uniqueUsers.size < 200000) stats.uniqueUsers.add(h);
    saveSoon();
}
function recordSearch() {
    getDay().searches++;
    stats.totalSearches++;
    saveSoon();
}
/** حذف أيام الإحصائيات الأقدم من مدة الاحتفاظ */
function pruneStats() {
    const cutoff = dayKey(Date.now() - STATS_RETENTION_DAYS * DAY_MS);
    for (const k of Object.keys(stats.days)) if (k < cutoff) delete stats.days[k];
}
function statsSummary() {
    const today = getDay();
    return {
        visitsToday: today.visits,
        uniqueToday: today.uniques.size,
        searchesToday: today.searches,
        totalVisits: stats.totalVisits,
        totalSearches: stats.totalSearches,
        uniqueUsers: stats.uniqueUsers.size,
        activeTokens: activeTokenCount(),
    };
}
/* ========================================================================
 * 5. التحديثات والإشعارات والجدولة
 * ====================================================================== */
/** نشر تحديث: يحفظه، ويرسل إعلاناً في القناة، ويصبح ظاهراً للموقع */
async function publishUpdate({ url, features }, by) {
    state.hasUpdate = true;
    state.url = url;
    state.features = features;
    state.updateId = crypto.randomBytes(6).toString('hex'); // يستخدمه الموقع لعرض الإشعار مرة واحدة
    state.publishedAt = Date.now();
    saveNow();
    const channel = await getChannel();
    if (channel) {
        await channel.send({
            embeds: [
                embed('success', '🚀 تحديث جديد متوفر!', null, [
                    ['🔗 الرابط', url],
                    ['✨ المميزات', features],
                    ['👤 بواسطة', by],
                ]),
            ],
        });
    }
}
/** إلغاء التحديث الحالي والإشعار والتحديث المجدول */
function clearUpdate() {
    state.hasUpdate = false;
    state.url = '';
    state.features = '';
    state.updateId = '';
    state.publishedAt = 0;
    state.notice = null;
    scheduledUpdate = null;
    saveNow();
}
/** يفصل الرابط عن المميزات في رسالة واحدة (الرابط أولاً ثم المميزات) */
function parseUpdateText(text) {
    const match = text.match(/https?:\/\/\S+/i);
    if (!match) return null;
    const url = match[0];
    return { url, features: text.replace(url, '').trim() || 'لم يتم تحديد مميزات.' };
}
/**
 * يحلل وقت الجدولة: "30" أو "30m" أو "2h" أو "1d" (أو د/س/ي) أو "2026-12-31 18:30" (UTC)
 * يعيد وقت التنفيذ بالـ ms أو null
 */
function parseWhen(text) {
    const t = text.trim();
    const rel = t.match(/^(\d+)\s*(min|m|h|d|دقيقة|د|ساعة|س|يوم|ي)?$/i);
    if (rel) {
        const n = Number(rel[1]);
        const u = (rel[2] || 'm').toLowerCase();
        const mult = ['h', 'ساعة', 'س'].includes(u) ? HOUR : ['d', 'يوم', 'ي'].includes(u) ? DAY_MS : MINUTE;
        const at = Date.now() + n * mult;
        return n > 0 && at - Date.now() <= 365 * DAY_MS ? at : null;
    }
    const abs = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/);
    if (abs) {
        const at = Date.parse(`${abs[1]}T${abs[2]}:00Z`);
        return Number.isFinite(at) && at > Date.now() ? at : null;
    }
    return null;
}
/** يفحص كل 15 ثانية إن حان وقت التحديث المجدول */
async function checkScheduled() {
    if (!scheduledUpdate || scheduledUpdate.runAt > Date.now()) return;
    const job = scheduledUpdate;
    scheduledUpdate = null;
    try {
        await publishUpdate(job, `${job.by} (مجدول)`);
    } catch (err) {
        console.error('فشل نشر التحديث المجدول:', err.message);
    }
    saveNow();
}
/* ========================================================================
 * 6. أدوات الواجهة (Embeds) والصلاحيات
 * ====================================================================== */
const COLORS = { success: 0x57f287, error: 0xed4245, info: 0x5865f2, warn: 0xfee75c };
const clip = (s, n = 1024) => String(s).slice(0, n) || '—';
/** تنسيق وقت ديسكورد: تاريخ كامل + وقت نسبي */
const stamp = (ms) => `<t:${Math.floor(ms / 1000)}:F> (<t:${Math.floor(ms / 1000)}:R>)`;
/** ينشئ Embed موحد الشكل: kind = success | error | info | warn */
function embed(kind, title, description, fields = []) {
    const e = new EmbedBuilder().setColor(COLORS[kind] || COLORS.info).setTitle(clip(title, 256)).setTimestamp();
    if (description) e.setDescription(clip(description, 4000));
    const list = fields.filter(Boolean).map(([name, value, inline]) => ({
        name: clip(name, 256),
        value: clip(value),
        inline: Boolean(inline),
    }));
    if (list.length) e.addFields(list);
    return e;
}
const reply = (target, e) => target.reply({ embeds: [e], allowedMentions: { repliedUser: false } });
function isAuthorized(message) {
    if (DEVELOPER_ID && message.author.id === DEVELOPER_ID) return true;
    return Boolean(
        message.member && message.member.permissions.has(PermissionsBitField.Flags.Administrator)
    );
}
function passwordsMatch(supplied, expected) {
    const a = Buffer.from(String(supplied), 'utf8');
    const b = Buffer.from(String(expected), 'utf8');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** يغلّف الأوامر الإدارية بفحص الصلاحية وكلمة المرور */
function admin(handler) {
    return async (message, args) => {
        const userId = message.author.id;
        const isDeveloper = Boolean(DEVELOPER_ID && userId === DEVELOPER_ID);

        // يبقى فحص صلاحيات الإدارة الحالي سارياً.
        if (!isAuthorized(message)) {
            const cmd = message.commandName || '?';
            logIntrusion({
                type: 'unauthorized_command',
                userId,
                user: message.author.tag,
                command: cmd,
                guild: message.guild ? message.guild.id : null,
            });
            alertDeveloper(`unauth:${userId}`, embed('warn', '⚠️ محاولة استخدام أمر إداري', null, [
                ['المستخدم', `<@${userId}> (${message.author.tag})`],
                ['الأمر', `!${cmd}`],
                ['السيرفر', message.guild ? message.guild.name : 'رسالة خاصة'],
            ]));
            return reply(message, embed(
                'error',
                '⛔ غير مصرّح',
                'هذا الأمر متاح فقط للمسؤولين (Administrator) أو المطور.'
            ));
        }

        // المطور المحدد لا يحتاج إلى كلمة المرور.
        if (isDeveloper) return handler(message, args);

        const authKey = `discord:${userId}`;

        if (pendingAdminAuth.has(userId)) {
            return reply(message, embed('warn', '⏳ تحقق جارٍ', 'لديك طلب تحقق مفتوح في الخاص.'));
        }

        if (!developerPassword) {
            return reply(message, embed(
                'error',
                '🔒 الحماية غير مهيأة',
                'لم تُضبط DEVELOPER_PASSWORD في متغيرات Railway؛ لم يُنفذ الأمر.'
            ));
        }

        const rate = rateStatus(authKey);
        if (rate.blocked) {
            return reply(message, embed(
                'error',
                '⏳ محاولات كثيرة',
                `انتظر ${rate.retryAfter} ثانية ثم حاول مجدداً.`
            ));
        }

        pendingAdminAuth.add(userId);
        try {
            const dm = await message.author.createDM();
            await dm.send('🔒 يرجى إدخال كلمة المرور لإكمال الأمر.');

            let response;
            try {
                const collected = await dm.awaitMessages({
                    filter: (m) => m.author.id === userId && !m.author.bot,
                    max: 1,
                    time: 30_000,
                    errors: ['time'],
                });
                response = collected.first();
            } catch {
                await dm.send('⌛ انتهت مهلة إدخال كلمة المرور. أعد كتابة الأمر للمحاولة من جديد.');
                return;
            }

            if (!passwordsMatch(response.content, developerPassword)) {
                logIntrusion({
                    type: 'admin_password_failed',
                    userId,
                    user: message.author.tag,
                    command: message.commandName || '?',
                });
                if (recordFailure(authKey)) {
                    logIntrusion({
                        type: 'admin_password_blocked',
                        userId,
                        reason: `blocked ${RATE_BLOCK_MS / MINUTE}min`,
                    });
                }
                await dm.send('❌ كلمة المرور غير صحيحة.');
                return;
            }

            recordSuccess(authKey);
            return await handler(message, args);
        } catch (err) {
            console.error('تعذر التحقق من كلمة مرور الأمر الإداري:', err.message);
            return reply(message, embed(
                'error',
                '❌ تعذر التحقق',
                'افتح الرسائل الخاصة للبوت ثم أعد كتابة الأمر.'
            ));
        } finally {
            pendingAdminAuth.delete(userId);
        }
    };
}
// المستخدمون الذين لديهم أمر تفاعلي جارٍ (يمنع تشغيل أمرين تفاعليين معاً)
const activeFlows = new Set();
const pendingAdminAuth = new Set();
/**
 * يسأل المستخدم سؤالاً وينتظر رده. يعيد رسالة الرد أو null عند انتهاء المهلة.
 * base: رسالة يمكن الرد عليها، seconds: مدة الانتظار
 */
async function ask(base, userId, title, text, seconds) {
    await reply(base, embed('info', title, text));
    try {
        const got = await base.channel.awaitMessages({
            filter: (m) => m.author.id === userId,
            max: 1,
            time: seconds * 1000,
            errors: ['time'],
        });
        return got.first();
    } catch {
        await base.channel.send({
            embeds: [embed('warn', '⌛ انتهت المهلة', `لم يصلني رد خلال ${seconds} ثانية. أعد كتابة الأمر للمحاولة من جديد.`)],
        });
        return null;
    }
}
/** يشغّل أمراً تفاعلياً مع منع التكرار لنفس المستخدم */
async function withFlow(message, fn) {
    const id = message.author.id;
    if (activeFlows.has(id)) {
        return reply(message, embed('warn', '⏳ لديك عملية جارية', 'أكمل العملية السابقة أو انتظر انتهاء مهلتها.'));
    }
    activeFlows.add(id);
    try {
        return await fn();
    } finally {
        activeFlows.delete(id);
    }
}
/** استخراج معرف مستخدم من رقم أو منشن */
function parseId(text) {
    const m = String(text || '').trim().match(/^<@!?(\d{15,25})>$|^(\d{15,25})$/);
    return m ? m[1] || m[2] : null;
}
function formatUptime(ms) {
    const s = Math.floor(ms / 1000);
    return `${Math.floor(s / 86400)} يوم، ${Math.floor((s % 86400) / 3600)} ساعة، ${Math.floor((s % 3600) / 60)} دقيقة`;
}
/* ========================================================================
 * 7. أوامر ديسكورد
 * ====================================================================== */
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel],
});
/** القناة النشطة لإرسال الإعلانات */
async function getChannel() {
    try {
        return client.channels.cache.get(activeChannelId) || (await client.channels.fetch(activeChannelId));
    } catch (err) {
        console.error('تعذر الوصول إلى القناة:', err.message);
        return null;
    }
}
// --- !تحديث : نشر تحديث (شاشة إجبارية + إعلان) ---
async function handleUpdate(message) {
    return withFlow(message, async () => {
        const r = await ask(message, message.author.id, '📝 تحديث جديد', 'أرسل الآن **الرابط** ثم المميزات في رسالة واحدة. لديك 60 ثانية.', 60);
        if (!r) return;
        const parsed = parseUpdateText(r.content.trim());
        if (!parsed) {
            return reply(r, embed('error', '❌ رابط غير صالح', 'لم أجد رابطاً يبدأ بـ http:// أو https://. أعد كتابة !تحديث.'));
        }
        await publishUpdate(parsed, message.author.tag);
        return reply(r, embed('success', '✅ تم نشر التحديث', 'سيظهر للمستخدمين عند فحص الموقع.', [
            ['🔗 الرابط', parsed.url],
            ['✨ المميزات', parsed.features],
        ]));
    });
}
// --- !تحديث_مجدول [الوقت] : جدولة تحديث ---
async function handleScheduleUpdate(message, args) {
    const when = parseWhen(args || '');
    if (!when) {
        return reply(message, embed('error', '❗ صيغة الوقت', 'الاستخدام: `!تحديث_مجدول 30m` أو `2h` أو `1d` أو `2026-12-31 18:30` (بتوقيت UTC).\nالرقم وحده يُعتبر دقائق.'));
    }
    return withFlow(message, async () => {
        const r = await ask(message, message.author.id, '🗓️ تحديث مجدول', `سيُنشر ${stamp(when)}.\nأرسل **الرابط** ثم المميزات في رسالة واحدة (60 ثانية).`, 60);
        if (!r) return;
        const parsed = parseUpdateText(r.content.trim());
        if (!parsed) {
            return reply(r, embed('error', '❌ رابط غير صالح', 'لم أجد رابطاً يبدأ بـ http:// أو https://. أعد كتابة الأمر.'));
        }
        scheduledUpdate = { runAt: when, ...parsed, by: message.author.tag };
        saveNow();
        return reply(r, embed('success', '✅ تمت جدولة التحديث', 'يمكنك إلغاؤه بـ !إلغاء.', [
            ['⏰ وقت النشر', stamp(when)],
            ['🔗 الرابط', parsed.url],
            ['✨ المميزات', parsed.features],
        ]));
    });
}
// --- !اشعار [نص] : إشعار يظهر في الموقع بدون شاشة إجبارية ---
async function handleNotice(message, args) {
    if (!args) return reply(message, embed('error', '❗ الاستخدام', '`!اشعار [نص الإشعار]`'));
    state.notice = { id: crypto.randomBytes(6).toString('hex'), text: args.slice(0, 500), at: Date.now() };
    saveNow();
    return reply(message, embed('success', '🔔 تم نشر الإشعار', 'سيظهر للمستخدمين في الموقع كإشعار.', [['النص', state.notice.text]]));
}
// --- !إلغاء : مسح التحديث والإشعار والجدولة ---
async function handleCancel(message) {
    const hadSchedule = Boolean(scheduledUpdate);
    clearUpdate();
    return reply(message, embed('success', '✅ تم إلغاء التحديث بنجاح', `الموقع الآن يعمل بشكل طبيعي للجميع.${hadSchedule ? '\nكما أُلغي التحديث المجدول.' : ''}`));
}
// --- !توليد : توكن بمدة وعدد استخدامات ---
async function handleGenerate(message) {
    return withFlow(message, async () => {
        const r1 = await ask(message, message.author.id, '🔑 توليد توكن', 'ممتاز! كم دقيقة تريد أن تكون صلاحية هذا التوكن؟ (اكتب رقماً فقط، مثلاً: 2 أو 60 أو 1440)', 30);
        if (!r1) return;
        const t1 = r1.content.trim();
        const minutes = /^\d+$/.test(t1) ? Number(t1) : NaN;
        if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > MAX_TOKEN_MINUTES) {
            return reply(r1, embed('error', '❌ قيمة غير صالحة', `اكتب رقماً صحيحاً بين 1 و ${MAX_TOKEN_MINUTES} دقيقة، ثم أعد كتابة !توليد.`));
        }
        const r2 = await ask(r1, message.author.id, '🔢 عدد الاستخدامات', 'كم مرة يمكن استخدام التوكن (عمليات بحث)؟ اكتب رقماً، أو **0** لعدد غير محدود.', 30);
        if (!r2) return;
        const t2 = r2.content.trim();
        const uses = /^\d+$/.test(t2) ? Number(t2) : NaN;
        if (!Number.isSafeInteger(uses) || uses > MAX_TOKEN_USES) {
            return reply(r2, embed('error', '❌ قيمة غير صالحة', `اكتب رقماً بين 0 و ${MAX_TOKEN_USES}، ثم أعد كتابة !توليد.`));
        }
        const token = uniqueToken('NX');
        const expiresAt = Date.now() + minutes * MINUTE;
        validTokens.set(token, { expiresAt, ownerId: null, maxUses: uses === 0 ? null : uses, uses: 0, createdAt: Date.now() });
        saveNow();
        return reply(r2, embed('success', '✅ تم توليد التوكن بنجاح', `## \`${token}\``, [
            ['⏱️ مدة الصلاحية', `${minutes} دقيقة`, true],
            ['🔢 الاستخدامات', uses === 0 ? 'غير محدود' : String(uses), true],
            ['📅 ينتهي في', `${stamp(expiresAt)}\n${new Date(expiresAt).toISOString().replace('T', ' ').slice(0, 19)} UTC`],
        ]));
    });
}
// --- !توكني : توكن شخصي لمدة 24 ساعة يُرسل في الخاص ---
async function handleMyToken(message) {
    if (blacklist.has(message.author.id)) {
        return reply(message, embed('error', '⛔ محظور', 'أنت محظور من استخدام التوكنات.'));
    }
    pruneTokens();
    let found = null;
    for (const [token, t] of validTokens) {
        if (t.ownerId === message.author.id && isActive(t)) found = { token, t };
    }
    let created = false;
    if (!found) {
        const token = uniqueToken('NX');
        const t = { expiresAt: Date.now() + USER_TOKEN_TTL_MS, ownerId: message.author.id, maxUses: null, uses: 0, createdAt: Date.now() };
        validTokens.set(token, t);
        found = { token, t };
        created = true;
        saveNow();
    }
    try {
        await message.author.send({
            embeds: [embed('success', '🔑 توكنك', `## \`${found.token}\``, [['⏳ ينتهي', stamp(found.t.expiresAt)]])],
        });
    } catch {
        if (created) {
            validTokens.delete(found.token);
            saveNow();
        }
        return reply(message, embed('error', '❌ تعذر إرسال رسالة خاصة', 'فعّل الرسائل الخاصة من إعدادات الخصوصية في السيرفر ثم أعد المحاولة.'));
    }
    if (message.guild) await reply(message, embed('success', '📩 تم', 'أرسلت لك التوكن في الخاص.'));
}
// --- توكن الزوار ---
async function handleGuestToken(message) {
    return reply(message, embed('info', '🎟️ توكن الزوار الحالي', `## \`${currentGuestToken}\``, [['⏳ ينتهي', stamp(guestTokenExpires)]]));
}
async function handleForceGuest(message) {
    rotateGuestToken();
    return reply(message, embed('success', '✅ تم توليد توكن زوار جديد', `## \`${currentGuestToken}\``, [
        ['⏳ ينتهي', stamp(guestTokenExpires)],
        ['ملاحظة', 'التوكن السابق لم يعد صالحاً.'],
    ]));
}
// --- الحظر ---
async function handleBan(message, args) {
    if (!args) {
        const list = [...blacklist.keys()].map((id) => `<@${id}> (${id})`).join('\n') || 'لا يوجد محظورون.';
        return reply(message, embed('info', '🚫 قائمة الحظر', list.slice(0, 4000)));
    }
    const id = parseId(args.split(/\s+/)[0]);
    if (!id) return reply(message, embed('error', '❗ الاستخدام', '`!حظر [ID]`'));
    if (id === message.author.id || id === DEVELOPER_ID || id === client.user?.id) {
        return reply(message, embed('error', '❌ غير ممكن', 'لا يمكن حظر هذا الحساب.'));
    }
    blacklist.set(id, { at: Date.now(), by: message.author.id });
    let revoked = 0;
    for (const t of validTokens.values()) if (t.ownerId === id) revoked++;
    saveNow();
    return reply(message, embed('success', '🚫 تم الحظر', `<@${id}> (${id}) لن يستطيع استخدام التوكنات.`, [
        ['🔑 توكناته', revoked ? `${revoked} توكن أصبح غير صالح` : 'لا توجد توكنات باسمه'],
    ]));
}
async function handleUnban(message, args) {
    const id = parseId((args || '').split(/\s+/)[0]);
    if (!id) return reply(message, embed('error', '❗ الاستخدام', '`!الغاء_حظر [ID]`'));
    if (!blacklist.delete(id)) return reply(message, embed('warn', 'غير محظور', `${id} ليس في قائمة الحظر.`));
    saveNow();
    return reply(message, embed('success', '✅ تم رفع الحظر', `<@${id}> (${id}) يمكنه استخدام التوكنات مجدداً.`));
}
// --- الإحصائيات ---
async function handleStats(message) {
    const s = statsSummary();
    return reply(message, embed('info', '📈 الإحصائيات', null, [
        ['👁️ زيارات اليوم', String(s.visitsToday), true],
        ['👥 زوار فريدون اليوم', String(s.uniqueToday), true],
        ['🔎 عمليات بحث اليوم', String(s.searchesToday), true],
        ['📊 إجمالي الزيارات', String(s.totalVisits), true],
        ['👤 إجمالي المستخدمين الفريدين', String(s.uniqueUsers), true],
        ['🔎 إجمالي عمليات البحث', String(s.totalSearches), true],
        ['🔑 التوكنات النشطة', String(s.activeTokens), true],
        ['🚫 المحظورون', String(blacklist.size), true],
    ]));
}
// --- الإذاعة والقناة ---
async function handleBroadcast(message, args) {
    if (!args) return reply(message, embed('error', '❗ الاستخدام', '`!اذاعة [الرسالة]`'));
    const channel = await getChannel();
    if (!channel) return reply(message, embed('error', '❌ القناة غير متاحة', 'تعذر الوصول إلى القناة المحددة. استخدم !قناة [ID].'));
    await channel.send({ content: args.slice(0, 2000), allowedMentions: { parse: [] } });
    return reply(message, embed('success', '✅ تم إرسال الإذاعة', null));
}
async function handleChannel(message, args) {
    const id = (args || '').trim().replace(/^<#(\d+)>$/, '$1');
    if (!/^\d{15,25}$/.test(id)) return reply(message, embed('error', '❗ الاستخدام', '`!قناة [ID]` (أرقام فقط)'));
    let channel = null;
    try {
        channel = await client.channels.fetch(id);
    } catch {}
    if (!channel || !channel.isTextBased()) {
        return reply(message, embed('error', '❌ قناة غير صالحة', 'لم أجد قناة نصية بهذا المعرف، أو لا أملك صلاحية الوصول إليها.'));
    }
    activeChannelId = id;
    saveNow();
    return reply(message, embed('success', '✅ تم تغيير القناة', `قناة التحديثات الآن <#${id}>.`));
}
// --- !اعضاء : قائمة أعضاء السيرفر (تحتاج تفعيل Server Members Intent في بوابة المطورين) ---
async function handleMembers(message) {
    if (!message.guild) return reply(message, embed('error', '❌ داخل سيرفر فقط', 'اكتب الأمر داخل السيرفر.'));
    let all = [];
    try {
        let after;
        for (;;) {
            const batch = await message.guild.members.list({ limit: 1000, after });
            if (!batch.size) break;
            all.push(...batch.values());
            after = batch.last().id;
            if (batch.size < 1000) break;
        }
    } catch (err) {
        return reply(message, embed('error', '❌ تعذر جلب الأعضاء', `فعّل **Server Members Intent** للبوت من Discord Developer Portal (Bot → Privileged Gateway Intents).\n\`${err.message}\``));
    }
    const lines = all.map((m) => `${m.user.tag} (${m.id})${m.user.bot ? ' [bot]' : ''}`);
    const bots = all.filter((m) => m.user.bot).length;
    const file = new AttachmentBuilder(Buffer.from(lines.join('\n'), 'utf8'), { name: 'members.txt' });
    return message.reply({
        embeds: [embed('info', `👥 أعضاء السيرفر: ${all.length}`, lines.slice(0, 20).join('\n') + (all.length > 20 ? '\n…' : ''), [
            ['👤 بشر', String(all.length - bots), true],
            ['🤖 بوتات', String(bots), true],
        ])],
        files: [file],
        allowedMentions: { repliedUser: false },
    });
}
// --- !رسالة [ID] [نص] : رسالة خاصة لعضو ---
async function handleDirectMessage(message, args) {
    const [rawId, ...rest] = (args || '').split(/\s+/);
    const id = parseId(rawId);
    const text = rest.join(' ').trim();
    if (!id || !text) return reply(message, embed('error', '❗ الاستخدام', '`!رسالة [ID] [الرسالة]`'));
    try {
        const user = await client.users.fetch(id);
        await user.send({ embeds: [embed('info', '📨 رسالة من الإدارة', text.slice(0, 4000))] });
    } catch {
        return reply(message, embed('error', '❌ تعذر الإرسال', 'المستخدم غير موجود أو أغلق رسائله الخاصة.'));
    }
    return reply(message, embed('success', '✅ تم إرسال الرسالة', `إلى <@${id}> (${id}).`));
}
// --- !تنظيف : حذف التوكنات المنتهية ---
async function handleCleanup(message) {
    const removed = pruneTokens(true);
    return reply(message, embed('success', '🧹 تم التنظيف', `حُذف ${removed} توكن منتهٍ أو مُستهلك.`, [['المتبقي', String(validTokens.size)]]));
}
// --- !نسخة_احتياطية : ملف JSON بالتوكنات والإحصائيات يُرسل في الخاص (يحتوي توكنات حساسة) ---
async function handleBackup(message) {
    const json = JSON.stringify(serialize(false), null, 2);
    const file = new AttachmentBuilder(Buffer.from(json, 'utf8'), { name: `backup-${dayKey()}.json` });
    try {
        await message.author.send({
            embeds: [embed('success', '💾 نسخة احتياطية', 'التوكنات والإحصائيات وقائمة الحظر. لا تشاركها مع أحد.')],
            files: [file],
        });
    } catch {
        return reply(message, embed('error', '❌ تعذر الإرسال في الخاص', 'فعّل رسائلك الخاصة ثم أعد المحاولة. (لا أرسل النسخة في القناة لأنها تحتوي توكنات.)'));
    }
    if (message.guild) await reply(message, embed('success', '📩 تم', 'أرسلت النسخة الاحتياطية في الخاص.'));
}
// --- !الامان : آخر الأحداث الأمنية ---
async function handleSecurity(message) {
    const last = recentIntrusions.slice(-10).reverse();
    const lines = last.map((e) => `\`${e.time.slice(11, 19)}\` **${e.type}** ${e.ip || e.userId || ''} ${e.reason || e.command || ''}`);
    return reply(message, embed('info', '🛡️ سجل الأمان', lines.join('\n') || 'لا توجد أحداث منذ التشغيل.', [
        ['فشل خلال آخر دقيقة', String(failTimes.filter((t) => Date.now() - t < MINUTE).length), true],
        ['عناوين محظورة الآن', String([...attempts.values()].filter((a) => a.blockedUntil > Date.now()).length), true],
        ['ملف السجل', INTRUSION_FILE],
    ]));
}
// --- !فك_ربط [توكن] : فك ربط توكن بجهازه (عند تغيير المستخدم لجهازه) ---
async function handleUnbindToken(message, args) {
    const t = validTokens.get((args || '').trim());
    if (!t) return reply(message, embed('error', '❌ توكن غير موجود', '`!فك_ربط [التوكن]`'));
    t.boundTo = null;
    saveNow();
    return reply(message, embed('success', '🔓 تم فك الربط', 'سيرتبط التوكن بأول جهاز يستخدمه بعد الآن.'));
}
// --- !حالة و !اعدادات (متاحان للجميع) ---
async function handleStatus(message) {
    return reply(message, embed('info', '📊 حالة البوت', null, [
        ['🟢 البوت', 'Online', true],
        ['🔄 التحديث', state.hasUpdate ? 'يوجد تحديث نشط' : 'لا يوجد تحديث نشط', true],
        ['🔗 الرابط الحالي', state.hasUpdate ? state.url : 'لا يوجد'],
        scheduledUpdate ? ['🗓️ تحديث مجدول', stamp(scheduledUpdate.runAt)] : null,
        ['#️⃣ معرف القناة (CHANNEL_ID)', activeChannelId],
    ]));
}
async function handleSettings(message) {
    return reply(message, embed('info', '⚙️ إعدادات البوت', null, [
        ['🤖 الاسم', client.user?.tag || '—', true],
        ['⏱️ وقت التشغيل', formatUptime(Date.now() - startedAt), true],
        ['#️⃣ القناة', activeChannelId, true],
        ['🌐 منفذ الخادم', String(PORT), true],
        ['📡 آخر /ping', stamp(lastPing)],
        ['💾 ملف البيانات', DATA_FILE],
        ['🍪 أصول الكوكيز المسموحة', ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join('\n') : 'غير محددة (ALLOWED_ORIGINS)'],
    ]));
}
async function handleChangeDeveloperPassword(message, args) {
    if (!DEVELOPER_ID || message.author.id !== DEVELOPER_ID) {
        return reply(message, embed('error', '⛔ غير مصرّح', 'هذا الأمر متاح للمطور فقط.'));
    }
    if (message.guild) {
        return reply(message, embed(
            'error',
            '🔒 استخدم الخاص',
            'أرسل هذا الأمر للبوت في رسالة خاصة كي لا تظهر كلمة المرور في قناة عامة.'
        ));
    }

    const newPassword = String(args || '');
    if (newPassword.length < 12) {
        return reply(message, embed(
            'error',
            '❌ كلمة مرور ضعيفة',
            'استخدم كلمة مرور لا تقل عن 12 حرفاً.'
        ));
    }

    developerPassword = newPassword;
    return reply(message, embed(
        'success',
        '✅ تم تغيير كلمة المرور',
        'التغيير فعال حتى إعادة تشغيل البوت. لجعله دائماً، حدّث DEVELOPER_PASSWORD في Railway أيضاً.'
    ));
}
// جدول الأوامر: الاسم (بدون !) -> الدالة. الأوامر الإدارية محمية بـ admin()
const commands = {
    'تحديث': admin(handleUpdate), update: admin(handleUpdate),
    'تحديث_مجدول': admin(handleScheduleUpdate), schedule_update: admin(handleScheduleUpdate),
    'اشعار': admin(handleNotice), 'إشعار': admin(handleNotice), notice: admin(handleNotice),
    'إلغاء': admin(handleCancel), 'الغاء': admin(handleCancel), cancel: admin(handleCancel),
    'توليد': admin(handleGenerate), generate: admin(handleGenerate),
    'حظر': admin(handleBan), ban: admin(handleBan),
    'الغاء_حظر': admin(handleUnban), 'إلغاء_حظر': admin(handleUnban), unban: admin(handleUnban),
    'احصائيات': admin(handleStats), 'إحصائيات': admin(handleStats), stats: admin(handleStats),
    'اذاعة': admin(handleBroadcast), 'إذاعة': admin(handleBroadcast), broadcast: admin(handleBroadcast),
    'قناة': admin(handleChannel), channel: admin(handleChannel),
    'اعضاء': admin(handleMembers), 'أعضاء': admin(handleMembers), members: admin(handleMembers),
    'رسالة': admin(handleDirectMessage), dm: admin(handleDirectMessage),
    'تنظيف': admin(handleCleanup), cleanup: admin(handleCleanup),
    'نسخة_احتياطية': admin(handleBackup), backup: admin(handleBackup),
    'الامان': admin(handleSecurity), 'الأمان': admin(handleSecurity), security: admin(handleSecurity),
    'فك_ربط': admin(handleUnbindToken), unbind_token: admin(handleUnbindToken),
    'توكن_الزوار': admin(handleGuestToken), guest_token: admin(handleGuestToken),
    'تحديث_توكن_الزوار': admin(handleForceGuest), force_guest_update: admin(handleForceGuest),
    'تغيير_كلمة_المرور': handleChangeDeveloperPassword,
    // متاحة للجميع
    'توكني': handleMyToken, mytoken: handleMyToken,
    'حالة': handleStatus, status: handleStatus,
    'اعدادات': handleSettings, settings: handleSettings,
};
const UNKNOWN_HELP =
    'الأمر غير معروف، الأوامر المتاحة هي: !تحديث، !إلغاء، !حالة\n\n' +
    '**الإدارة:** !تحديث_مجدول، !اشعار، !توليد، !حظر، !الغاء_حظر، !احصائيات، !اذاعة، !قناة، !اعضاء، !رسالة، !تنظيف، !نسخة_احتياطية، !الامان، !فك_ربط، !توكن_الزوار، !تحديث_توكن_الزوار\n' +
    '**للجميع:** !توكني، !حالة، !اعدادات';
// حماية من معالجة الرسالة نفسها مرتين داخل هذه العملية
const handledMessages = new Set();
client.on('messageCreate', async (message) => {
    try {
        if (message.author.bot || !message.content.startsWith('!')) return;
        if (handledMessages.has(message.id)) return;
        handledMessages.add(message.id);
        if (handledMessages.size > 500) handledMessages.delete(handledMessages.values().next().value);
        const body = message.content.slice(1).trim();
        const name = body.split(/\s+/)[0].toLowerCase();
        if (!name) return;
        const args = body.slice(name.length).trim();
        message.commandName = name;
        const handler = Object.hasOwn(commands, name) ? commands[name] : null;
        if (handler) {
            await handler(message, args);
        } else {
            await reply(message, embed('warn', '❓ أمر غير معروف', UNKNOWN_HELP));
        }
    } catch (err) {
        console.error('خطأ أثناء تنفيذ الأمر:', err);
        try {
            await reply(message, embed('error', '⚠️ حدث خطأ', 'حدث خطأ أثناء تنفيذ الأمر. حاول مرة أخرى.'));
        } catch {}
    }
});
client.once('clientReady', async () => {
    console.log(`✅ البوت شغال الآن باسم: ${client.user.tag}`);
    const channel = await getChannel();
    if (channel) {
        try {
            await channel.send({ embeds: [embed('success', '✅ البوت يعمل', 'تم تشغيل البوت وهو الآن يراقب التحديثات.')] });
        } catch (err) {
            console.error('تعذر إرسال رسالة التشغيل:', err.message);
        }
    }
});
client.on('error', (err) => console.error('Discord client error:', err));
/* ========================================================================
 * 8. خادم الويب (API)
 *   GET /ping                    إشارة حياة من الموقع (تُحسب زيارة)
 *   GET /api/check-update        JSONP: handleUpdateData({...})
 *   GET /api/verify-token?token= فحص توكن (لا يستهلك استخداماً)
 *   GET /api/use-token?token=    يستهلك استخداماً واحداً (عملية بحث)
 *   GET /api/login?token=        فحص + تعيين كوكي تسجيل دخول تلقائي
 *   GET /api/session             هل الكوكي الحالي صالح؟
 *   GET /api/logout              مسح الكوكي
 *   GET /api/stats               إحصائيات عامة
 * ====================================================================== */
/** عنوان الزائر خلف بروكسي Railway */
function clientIp(req) {
    const real = req.headers['x-real-ip'];
    if (real) return String(real).trim();
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',').pop().trim(); // آخر عنوان أضافه البروكسي
    return req.socket.remoteAddress || 'unknown';
}
/**
 * ترويسات CORS.
 * - مسارات الكوكي (/api/login و/api/session و/api/logout): الكوكيز فقط للأصول في ALLOWED_ORIGINS.
 * - باقي المسارات لا تستخدم كوكيز، فنعكس أصل الطلب مع Allow-Credentials كي لا يرفضها
 *   المتصفح إذا أرسلتها الصفحة بـ credentials: 'include'.
 */
function applyCors(req, res) {
    const origin = req.headers.origin;
    let pathname = '';
    try {
        pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {}
    const cookieRoute = ['/api/login', '/api/session', '/api/logout'].includes(pathname);
    if (origin && (ALLOWED_ORIGINS.includes(origin) || !cookieRoute)) {
        // السماح بالاتصال من أي مصدر للمسارات العادية
        if (!cookieRoute) {
            res.setHeader('Access-Control-Allow-Origin', '*');
        } else if (origin && ALLOWED_ORIGINS.includes(origin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Access-Control-Allow-Credentials', 'true');
            res.setHeader('Vary', 'Origin');
        } else {
            res.setHeader('Access-Control-Allow-Origin', '*');
        }
    }
    // ترويسات CORS الأساسية
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, X-Device-Id');
    res.setHeader('Access-Control-Max-Age', '86400');
}
function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}
// --- كوكي الجلسة: base64url(JSON{t,e}) + '.' + HMAC ---
function signSession(token, exp) {
    const payload = Buffer.from(JSON.stringify({ t: token, e: exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
}
function readSession(req) {
    const header = req.headers.cookie || '';
    const m = header.split(/;\s*/).find((c) => c.startsWith(`${COOKIE_NAME}=`));
    if (!m) return null;
    const [payload, sig] = m.slice(COOKIE_NAME.length + 1).split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return data.e > Date.now() ? data : null;
    } catch {
        return null;
    }
}
function cookieHeader(value, maxAgeMs) {
    // SameSite=None + Secure ليعمل الكوكي بين نطاق الموقع ونطاق البوت
    return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}
/** صياغة رد فحص التوكن للموقع */
function tokenReply(check) {
    if (check.ok) return { valid: true, expiresAt: check.expiresAt, remainingUses: check.remainingUses };
    return { valid: false, reason: check.reason, message: REASON_MESSAGES[check.reason] };
}
/** فحص توكن مع تحديد المحاولات وربط الجهاز وتسجيل الفشل؛ يعيد { status, body, check } */
function guardedCheck(req, token) {
    const ip = clientIp(req);
    const rate = rateStatus(ip);
    if (rate.blocked) {
        return { status: 429, body: { valid: false, reason: 'rate_limited', message: REASON_MESSAGES.rate_limited, retryAfter: rate.retryAfter } };
    }
    const check = checkToken(token, requestBinding(req));
    if (check.ok) {
        recordSuccess(ip);
    } else {
        // التوكن حقيقي (منتهٍ/مستهلك/مربوط/محظور) أم مجهول؟
        recordFailedLogin(ip, token, check.reason, check.reason !== 'invalid');
        // التخمين الخاطئ ومحاولة استخدام توكن مربوط بجهاز آخر يُحتسبان ضمن حد الـ 5
        if (check.reason === 'invalid' || check.reason === 'bound') {
            if (recordFailure(ip)) logIntrusion({ type: 'ip_blocked', ip, reason: `blocked ${RATE_BLOCK_MS / MINUTE}min` });
        }
    }
    return { status: check.ok ? 200 : check.reason === 'bound' ? 403 : 200, body: tokenReply(check), check };
}
const server = http.createServer((req, res) => {
    try {
        applyCors(req, res);
        // حد الطلبات العام: 60 طلباً في الدقيقة لكل IP
        const flood = floodCheck(clientIp(req));
        if (!flood.ok) {
            if (flood.first) {
                flood.mark();
                logIntrusion({ type: 'flood', ip: clientIp(req), reason: `>${FLOOD_MAX_REQUESTS} req/min` });
            }
            res.setHeader('Retry-After', String(flood.retryAfter));
            return sendJson(res, 429, { error: 'too_many_requests', message: 'طلبات كثيرة جداً. حاول لاحقاً.', retryAfter: flood.retryAfter });
        }
        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            return res.end();
        }
        const url = new URL(req.url, 'http://localhost');
        const token = (url.searchParams.get('token') || '').trim();
        switch (url.pathname) {
            case '/ping':
                lastPing = Date.now();
                pingAlertSent = false;
                recordVisit(clientIp(req));
                return sendJson(res, 200, { status: 'ok' });
            case '/api/check-update': {
                const payload = JSON.stringify({
                    hasUpdate: state.hasUpdate,
                    url: state.url,
                    features: state.features,
                    updateId: state.updateId, // معرّف فريد: اعرض الإشعار مرة واحدة لكل معرّف
                    publishedAt: state.publishedAt,
                    notice: state.notice, // { id, text, at } أو null
                })
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
                return res.end(`handleUpdateData(${payload});`);
            }
            case '/api/verify-token': {
                const r = guardedCheck(req, token);
                return sendJson(res, r.status, r.body);
            }
            case '/api/use-token': {
                const r = guardedCheck(req, token);
                if (!r.check || !r.check.ok) return sendJson(res, r.status, { ok: false, ...r.body });
                if (r.check.entry) {
                    r.check.entry.uses++;
                    saveSoon();
                }
                recordSearch();
                const remaining = r.check.entry && r.check.entry.maxUses !== null ? r.check.entry.maxUses - r.check.entry.uses : null;
                return sendJson(res, 200, { ok: true, valid: true, expiresAt: r.check.expiresAt, remainingUses: remaining });
            }
            case '/api/login': {
                const r = guardedCheck(req, token);
                if (!r.check || !r.check.ok) return sendJson(res, r.status, r.body);
                const exp = Math.min(r.check.expiresAt ?? Infinity, Date.now() + COOKIE_MAX_AGE_MS);
                res.setHeader('Set-Cookie', cookieHeader(signSession(token, exp), exp - Date.now()));
                return sendJson(res, 200, r.body);
            }
            case '/api/session': {
                const s = readSession(req);
                if (!s) return sendJson(res, 200, { valid: false, reason: 'no_session', message: 'لا توجد جلسة.' });
                const check = checkToken(s.t, requestBinding(req)); // نعيد فحص التوكن: قد ينتهي أو يُحظر صاحبه أو يتبدل توكن الزوار
                return sendJson(res, 200, tokenReply(check));
            }
            case '/api/logout':
                res.setHeader('Set-Cookie', cookieHeader('', 0));
                return sendJson(res, 200, { ok: true });
            case '/api/stats': {
                const s = statsSummary();
                return sendJson(res, 200, { visits: s.totalVisits, ...s });
            }
            default:
                return sendJson(res, 404, { error: 'not found' });
        }
    } catch (err) {
        console.error('HTTP error:', err);
        res.writeHead(500);
        res.end();
    }
});
/* ========================================================================
 * 9. التشغيل والإيقاف
 * ====================================================================== */
/** مهام دورية: تنظيف التوكنات القديمة والإحصائيات، ومراقبة /ping، وتنظيف جدول المحاولات */
function startTimers() {
    setInterval(checkScheduled, 15 * 1000);
    setInterval(async () => {
        pruneTokens();
        pruneStats();
        for (const [ip, f] of floods) if (Date.now() - f.start >= FLOOD_WINDOW_MS) floods.delete(ip);
        for (const [ip, a] of attempts) if (a.blockedUntil < Date.now() && Date.now() - a.first > RATE_WINDOW_MS) attempts.delete(ip);
        try {
            // لم تصل إشارة /ping منذ 24 ساعة: تنبيه في القناة (مرة واحدة)
            if (Date.now() - lastPing >= DAY_MS && !pingAlertSent) {
                const channel = await getChannel();
                if (channel) {
                    await channel.send({ embeds: [embed('error', '🚨 تنبيه', 'مرت 24 ساعة دون استلام إشارة /ping من الموقع. تأكد أن الموقع يعمل.')] });
                    pingAlertSent = true;
                }
            }
        } catch (err) {
            console.error('خطأ في فحص الـ ping:', err.message);
        }
    }, HOUR);
}
function shutdown() {
    saveNow();
    process.exit(0);
}
function start() {
    loadData();
    rotateGuestToken();
    startTimers();
    server.listen(PORT, '0.0.0.0', () => console.log(`🌐 الخادم يعمل على المنفذ ${PORT}`));
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));
    if (!process.env.DISCORD_TOKEN) {
        console.error('⚠️ DISCORD_TOKEN غير موجود؛ الخادم يعمل لكن البوت لن يسجّل الدخول.');
    } else {
        client.login(process.env.DISCORD_TOKEN).catch((err) => console.error('فشل تسجيل الدخول:', err.message));
    }
}
start();
// يُصدَّر للاختبار فقط
module.exports = { commands, validTokens, blacklist, stats, state, checkToken, parseWhen, get scheduledUpdate() { return scheduledUpdate; }, get currentGuestToken() { return currentGuestToken; }, saveNow, checkScheduled };
