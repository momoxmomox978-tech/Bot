require('dotenv').config();
const http = require('http');
const crypto = require('crypto');
const {
    Client,
    GatewayIntentBits,
    EmbedBuilder,
    PermissionsBitField,
} = require('discord.js');

let activeChannelId = process.env.CHANNEL_ID || '1578874628061921413';
const DEVELOPER_ID = process.env.DEVELOPER_ID || '';
const PORT = process.env.PORT || 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const startedAt = Date.now();
const GUEST_TOKEN_TTL_MS = Number(process.env.GUEST_TOKEN_TTL_MS) || 60 * 60 * 1000;
const MAX_TOKEN_MINUTES = 525600; // سنة
const USER_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
// expiresAt: رقم (ms) أو null = لا ينتهي أبداً
const validTokens = new Map(); // token -> { expiresAt, ownerId? }

function pruneTokens() {
    const now = Date.now();
    for (const [token, t] of validTokens) {
        if (t.expiresAt !== null && t.expiresAt <= now) validTokens.delete(token);
    }
}

// ---------- guest token (rotates every hour) ----------
let currentGuestToken = '';
let guestTokenExpires = 0;
let guestTimer = null;

function rotateGuestToken() {
    currentGuestToken = `GUEST-${randomBlock()}-${randomBlock()}`;
    guestTokenExpires = Date.now() + GUEST_TOKEN_TTL_MS;
    // نعيد جدولة المؤقت لكي يبقى التوكن الجديد صالحاً مدته الكاملة حتى لو غُيّر يدوياً
    clearTimeout(guestTimer);
    guestTimer = setTimeout(rotateGuestToken, GUEST_TOKEN_TTL_MS);
    console.log('🔄 تم توليد توكن زوار جديد.');
}

function findValidToken(token) {
    if (
        token &&
        currentGuestToken &&
        token === currentGuestToken &&
        guestTokenExpires > Date.now()
    ) {
        return { token, expiresAt: guestTokenExpires };
    }
    const t = validTokens.get(token);
    if (!t) return null;
    if (t.expiresAt !== null && t.expiresAt <= Date.now()) return null;
    return t;
}
let visits = 0;

// ---------- in-memory state ----------
const state = { hasUpdate: false, url: '', features: '' };
let lastPing = Date.now();
let pingAlertSent = false;

// ---------- Discord client ----------
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
});

async function getChannel() {
    try {
        return client.channels.cache.get(activeChannelId) || (await client.channels.fetch(activeChannelId));
    } catch (err) {
        console.error('تعذر الوصول إلى القناة:', err.message);
        return null;
    }
}

function formatUptime(ms) {
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${d} يوم، ${h} ساعة، ${m} دقيقة`;
}

function isAuthorized(message) {
    if (DEVELOPER_ID && message.author.id === DEVELOPER_ID) return true;
    return Boolean(
        message.member &&
        message.member.permissions.has(PermissionsBitField.Flags.Administrator)
    );
}

const DENIED = '⛔ هذا الأمر متاح فقط للمسؤولين (Administrator) أو المطور.';

// يغلّف الأوامر المحمية بفحص الصلاحية
function admin(handler) {
    return async (message, args) => {
        if (!isAuthorized(message)) return message.reply(DENIED);
        return handler(message, args);
    };
}

function randomBlock() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (const b of crypto.randomBytes(4)) out += chars[b % chars.length];
    return out;
}

// ---------- commands ----------
async function handleUpdate(message) {
    await message.reply('📝 أرسل الآن **الرابط** والمميزات في رسالة واحدة (الرابط أولاً ثم المميزات). لديك 60 ثانية.');

    let collected;
    try {
        collected = await message.channel.awaitMessages({
            filter: (m) => m.author.id === message.author.id,
            max: 1,
            time: 60_000,
            errors: ['time'],
        });
    } catch {
        return message.channel.send('⌛ انتهت المهلة (60 ثانية). أعد المحاولة بكتابة !تحديث.');
    }

    const reply = collected.first();
    const text = reply.content.trim();
    const match = text.match(/https?:\/\/\S+/i);
    if (!match) {
        return reply.reply('❌ لم أجد رابطاً صالحاً (يبدأ بـ http:// أو https://). أعد المحاولة بكتابة !تحديث.');
    }
    const url = match[0];
    const features = text.replace(url, '').trim() || 'لم يتم تحديد مميزات.';

    state.hasUpdate = true;
    state.url = url;
    state.features = features;

    const embed = new EmbedBuilder()
        .setTitle('🚀 تحديث جديد متوفر!')
        .setColor(0x57f287)
        .addFields(
            { name: '🔗 الرابط', value: url.slice(0, 1024) },
            { name: '✨ المميزات', value: features.slice(0, 1024) }
        )
        .setTimestamp();

    const channel = await getChannel();
    if (channel) await channel.send({ embeds: [embed] });
    await reply.reply('✅ تم حفظ التحديث ونشره بنجاح. سيظهر للمستخدمين عند فحص الموقع.');
}

async function handleCancel(message) {
    state.hasUpdate = false;
    state.url = '';
    state.features = '';
    return message.reply('✅ تم إلغاء التحديث بنجاح. الموقع الآن يعمل بشكل طبيعي للجميع.');
}

async function handleGenerate(message) {
    await message.reply('ممتاز! كم دقيقة تريد أن تكون صلاحية هذا التوكن؟ (اكتب رقماً فقط، مثلاً: 2 أو 60 أو 1440)');

    let collected;
    try {
        collected = await message.channel.awaitMessages({
            filter: (m) => m.author.id === message.author.id,
            max: 1,
            time: 30_000,
            errors: ['time'],
        });
    } catch {
        return message.channel.send('⌛ انتهت المهلة (30 ثانية). أعد المحاولة بكتابة !توليد.');
    }

    const reply = collected.first();
    const text = reply.content.trim();
    const minutes = /^\d+$/.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > MAX_TOKEN_MINUTES) {
        return reply.reply(`❌ قيمة غير صالحة. اكتب رقماً صحيحاً بين 1 و ${MAX_TOKEN_MINUTES} دقيقة، ثم أعد المحاولة بكتابة !توليد.`);
    }

    let token;
    do {
        token = `NX-${randomBlock()}-${randomBlock()}`;
    } while (validTokens.has(token));
    const expiresAt = Date.now() + minutes * 60_000;
    validTokens.set(token, { expiresAt });

    const ts = Math.floor(expiresAt / 1000);
    const embed = new EmbedBuilder()
        .setTitle('✅ تم توليد التوكن بنجاح')
        .setColor(0x57f287)
        .setDescription(`## \`${token}\``)
        .addFields(
            { name: '⏱️ مدة الصلاحية', value: `${minutes} دقيقة`, inline: true },
            {
                name: '📅 ينتهي في',
                value: `<t:${ts}:F> (<t:${ts}:R>)\n${new Date(expiresAt).toISOString().replace('T', ' ').slice(0, 19)} UTC`,
                inline: true,
            }
        )
        .setTimestamp();
    return reply.reply({ embeds: [embed] });
}

async function handleMyToken(message) {
    pruneTokens();
    // إن كان لدى المستخدم توكن ساري، نعيد إرساله بدل توليد آخر
    let entry = null;
    for (const [token, t] of validTokens) {
        if (t.ownerId === message.author.id) entry = { token, ...t };
    }
    if (!entry) {
        let token;
        do {
            token = `NX-${randomBlock()}-${randomBlock()}`;
        } while (validTokens.has(token));
        entry = { token, expiresAt: Date.now() + USER_TOKEN_TTL_MS, ownerId: message.author.id };
        validTokens.set(token, { expiresAt: entry.expiresAt, ownerId: entry.ownerId });
    }
    const exp = Math.floor(entry.expiresAt / 1000);
    try {
        await message.author.send(
            `🔑 توكنك: \`${entry.token}\`\n⏳ ينتهي: <t:${exp}:F> (<t:${exp}:R>)`
        );
    } catch {
        validTokens.delete(entry.token);
        return message.reply('❌ تعذر إرسال رسالة خاصة. فعّل الرسائل الخاصة من إعدادات الخصوصية في السيرفر ثم أعد المحاولة.');
    }
    if (message.guild) await message.reply('📩 أرسلت لك التوكن في الخاص.');
}

async function handleGuestToken(message) {
    const exp = Math.floor(guestTokenExpires / 1000);
    return message.reply(`🎟️ توكن الزوار الحالي: \`${currentGuestToken}\`\n⏳ ينتهي: <t:${exp}:F> (<t:${exp}:R>)`);
}

async function handleForceGuest(message) {
    rotateGuestToken();
    const exp = Math.floor(guestTokenExpires / 1000);
    return message.reply(`✅ تم توليد توكن زوار جديد: \`${currentGuestToken}\`\n⏳ ينتهي: <t:${exp}:F> (<t:${exp}:R>)\nالتوكن السابق لم يعد صالحاً.`);
}

async function handleStats(message) {
    return message.reply(`📈 عدد الزيارات (إشارات /ping): **${visits}**\n🔑 عدد التوكنات الصالحة: ${(pruneTokens(), validTokens.size)}`);
}

async function handleBroadcast(message, args) {
    if (!args) return message.reply('❗ الاستخدام: !اذاعة [الرسالة]');
    const channel = await getChannel();
    if (!channel) return message.reply('❌ تعذر الوصول إلى القناة المحددة. استخدم !قناة [ID].');
    await channel.send({ content: args.slice(0, 2000), allowedMentions: { parse: [] } });
    return message.reply('✅ تم إرسال الإذاعة.');
}

async function handleChannel(message, args) {
    const id = (args || '').trim().replace(/^<#(\d+)>$/, '$1');
    if (!/^\d{15,25}$/.test(id)) return message.reply('❗ الاستخدام: !قناة [ID] (أرقام فقط).');
    let channel;
    try {
        channel = await client.channels.fetch(id);
    } catch {
        channel = null;
    }
    if (!channel || !channel.isTextBased()) {
        return message.reply('❌ لم أجد قناة نصية بهذا المعرف، أو لا أملك صلاحية الوصول إليها.');
    }
    activeChannelId = id;
    return message.reply(`✅ تم تغيير قناة التحديثات إلى <#${id}>.\n(يُحفظ في الذاكرة فقط؛ لجعله دائماً عيّن المتغير CHANNEL_ID في Railway.)`);
}

async function handleStatus(message) {
    return message.reply(
        [
            '📊 **حالة البوت**',
            '🟢 حالة البوت: Online',
            `🔄 حالة التحديث: ${state.hasUpdate ? 'يوجد تحديث نشط' : 'لا يوجد تحديث نشط'}`,
            `🔗 رابط التحديث الحالي: ${state.hasUpdate ? state.url : 'لا يوجد'}`,
            `#️⃣ معرف القناة (CHANNEL_ID): ${activeChannelId}`,
        ].join('\n')
    );
}

async function handleSettings(message) {
    return message.reply(
        [
            '⚙️ **إعدادات البوت**',
            `🤖 الاسم: ${client.user.tag}`,
            `⏱️ وقت التشغيل: ${formatUptime(Date.now() - startedAt)}`,
            `#️⃣ القناة: ${activeChannelId}`,
            `🌐 منفذ الخادم: ${PORT}`,
            `📡 آخر إشارة /ping: ${new Date(lastPing).toISOString()}`,
            '⏰ مهلة التنبيه: 24 ساعة',
        ].join('\n')
    );
}

const commands = {
    'تحديث': admin(handleUpdate),
    update: admin(handleUpdate),
    'إلغاء': admin(handleCancel),
    cancel: admin(handleCancel),
    'توليد': admin(handleGenerate),
    generate: admin(handleGenerate),
    'احصائيات': admin(handleStats),
    'إحصائيات': admin(handleStats),
    stats: admin(handleStats),
    'اذاعة': admin(handleBroadcast),
    'إذاعة': admin(handleBroadcast),
    broadcast: admin(handleBroadcast),
    'قناة': admin(handleChannel),
    channel: admin(handleChannel),
    'توكن_الزوار': admin(handleGuestToken),
    guest_token: admin(handleGuestToken),
    'تحديث_توكن_الزوار': admin(handleForceGuest),
    force_guest_update: admin(handleForceGuest),
    'توكني': handleMyToken,
    mytoken: handleMyToken,
    'حالة': handleStatus,
    status: handleStatus,
    'اعدادات': handleSettings,
    settings: handleSettings,
};

const handledMessages = new Set();

client.on('messageCreate', async (message) => {
    try {
        if (message.author.bot || !message.content.startsWith('!')) return;
        // حماية من معالجة الرسالة نفسها مرتين داخل هذه العملية
        if (handledMessages.has(message.id)) return;
        handledMessages.add(message.id);
        if (handledMessages.size > 500) handledMessages.delete(handledMessages.values().next().value);
        const body = message.content.slice(1).trim();
        const name = body.split(/\s+/)[0].toLowerCase();
        if (!name) return;
        const args = body.slice(name.length).trim();
        const handler = Object.hasOwn(commands, name) ? commands[name] : null;
        if (handler) {
            await handler(message, args);
        } else {
            await message.reply('الأمر غير معروف، الأوامر المتاحة هي: !تحديث، !إلغاء، !إذاعة، !إحصائيات، !قناة، !توليد، !حالة، !اعدادات');
        }
    } catch (err) {
        console.error('خطأ أثناء تنفيذ الأمر:', err);
        try {
            await message.reply('⚠️ حدث خطأ أثناء تنفيذ الأمر. حاول مرة أخرى.');
        } catch {}
    }
});

client.once('clientReady', async () => {
    console.log(`✅ البوت شغال الآن باسم: ${client.user.tag}`);
    const channel = await getChannel();
    if (channel) {
        try {
            await channel.send('✅ **البوت تم تشغيله بنجاح وهو الآن يراقب التحديثات.**');
        } catch (err) {
            console.error('تعذر إرسال رسالة التشغيل:', err.message);
        }
    }
});

client.on('error', (err) => console.error('Discord client error:', err));

// ---------- daily ping watchdog ----------
setInterval(async () => {
    pruneTokens();
    try {
        if (Date.now() - lastPing >= DAY_MS && !pingAlertSent) {
            const channel = await getChannel();
            if (channel) {
                await channel.send('🚨 **تنبيه:** مرت 24 ساعة دون استلام إشارة /ping من الموقع. تأكد أن الموقع يعمل.');
                pingAlertSent = true;
            }
        }
    } catch (err) {
        console.error('خطأ في فحص الـ ping:', err.message);
    }
}, 60 * 60 * 1000);

// ---------- web server ----------
const server = http.createServer((req, res) => {
    try {
        res.setHeader('Access-Control-Allow-Origin', '*');
        const { pathname } = new URL(req.url, 'http://localhost');
        if (pathname === '/ping') {
            lastPing = Date.now();
            visits++;
            pingAlertSent = false;
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (pathname === '/api/verify-token') {
            const token = new URL(req.url, 'http://localhost').searchParams.get('token') || '';
            const entry = findValidToken(token.trim());
            const body = entry ? { valid: true, expiresAt: entry.expiresAt } : { valid: false };
            res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
            });
            return res.end(JSON.stringify(body));
        }
        if (pathname === '/api/stats') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({ visits }));
        }
        if (pathname === '/api/check-update') {
            const payload = JSON.stringify({
                hasUpdate: state.hasUpdate,
                url: state.url,
                features: state.features,
            })
                .replace(/\u2028/g, '\\u2028')
                .replace(/\u2029/g, '\\u2029');
            res.writeHead(200, {
                'Content-Type': 'application/javascript; charset=utf-8',
                'Cache-Control': 'no-store',
            });
            return res.end(`handleUpdateData(${payload});`);
        }
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'not found' }));
    } catch (err) {
        console.error('HTTP error:', err);
        res.writeHead(500);
        res.end();
    }
});

rotateGuestToken();
server.listen(PORT, '0.0.0.0', () => console.log(`🌐 الخادم يعمل على المنفذ ${PORT}`));

process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

if (!process.env.DISCORD_TOKEN) {
    console.error('⚠️ DISCORD_TOKEN غير موجود؛ الخادم يعمل لكن البوت لن يسجّل الدخول.');
} else {
    client.login(process.env.DISCORD_TOKEN).catch((err) => console.error('فشل تسجيل الدخول:', err.message));
}
