require('dotenv').config();
const http = require('http');
const crypto = require('crypto');
const {
    Client,
    GatewayIntentBits,
    EmbedBuilder,
    PermissionsBitField,
} = require('discord.js');

const CHANNEL_ID = process.env.CHANNEL_ID || '1578874628061921413';
const PORT = process.env.PORT || 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const startedAt = Date.now();
const STATIC_TOKEN = process.env.VERIFY_TOKEN || 'NX-ULTRA-2024';
const generatedTokens = new Set();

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
        return client.channels.cache.get(CHANNEL_ID) || (await client.channels.fetch(CHANNEL_ID));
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

function canManage(message) {
    return (
        message.member &&
        message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)
    );
}

// ---------- commands ----------
async function handleUpdate(message) {
    if (!canManage(message)) {
        return message.reply('⛔ هذا الأمر يتطلب صلاحية "إدارة السيرفر".');
    }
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
    if (!canManage(message)) {
        return message.reply('⛔ هذا الأمر يتطلب صلاحية "إدارة السيرفر".');
    }
    state.hasUpdate = false;
    state.url = '';
    state.features = '';
    return message.reply('✅ تم إلغاء التحديث بنجاح. الموقع الآن يعمل بشكل طبيعي للجميع.');
}

async function handleGenerate(message) {
    if (!canManage(message)) {
        return message.reply('⛔ هذا الأمر يتطلب صلاحية "إدارة السيرفر".');
    }
    const token = 'NX-' + crypto.randomBytes(8).toString('hex').toUpperCase();
    generatedTokens.add(token);
    return message.reply(`🔑 التوكن الجديد: \`${token}\`\n(محفوظ في الذاكرة فقط، ويُمسح عند إعادة تشغيل البوت.)`);
}

async function handleStatus(message) {
    return message.reply(
        [
            '📊 **حالة البوت**',
            '🟢 حالة البوت: Online',
            `🔄 حالة التحديث: ${state.hasUpdate ? 'يوجد تحديث نشط' : 'لا يوجد تحديث نشط'}`,
            `🔗 رابط التحديث الحالي: ${state.hasUpdate ? state.url : 'لا يوجد'}`,
            `#️⃣ معرف القناة (CHANNEL_ID): ${CHANNEL_ID}`,
        ].join('\n')
    );
}

async function handleSettings(message) {
    return message.reply(
        [
            '⚙️ **إعدادات البوت**',
            `🤖 الاسم: ${client.user.tag}`,
            `⏱️ وقت التشغيل: ${formatUptime(Date.now() - startedAt)}`,
            `#️⃣ القناة: ${CHANNEL_ID}`,
            `🌐 منفذ الخادم: ${PORT}`,
            `📡 آخر إشارة /ping: ${new Date(lastPing).toISOString()}`,
            '⏰ مهلة التنبيه: 24 ساعة',
        ].join('\n')
    );
}

const commands = {
    'تحديث': handleUpdate,
    update: handleUpdate,
    'إلغاء': handleCancel,
    cancel: handleCancel,
    'توليد': handleGenerate,
    generate: handleGenerate,
    'حالة': handleStatus,
    status: handleStatus,
    'اعدادات': handleSettings,
    settings: handleSettings,
};

client.on('messageCreate', async (message) => {
    try {
        if (message.author.bot || !message.content.startsWith('!')) return;
        const name = message.content.slice(1).trim().split(/\s+/)[0].toLowerCase();
        if (!name) return;
        const handler = commands[name];
        if (handler) {
            await handler(message);
        } else {
            await message.reply('الأمر غير معروف، الأوامر المتاحة هي: !تحديث، !إلغاء، !حالة');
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
            pingAlertSent = false;
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (pathname === '/api/verify-token') {
            const token = new URL(req.url, 'http://localhost').searchParams.get('token') || '';
            const valid = token === STATIC_TOKEN || generatedTokens.has(token);
            res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
            });
            return res.end(JSON.stringify({ valid }));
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

server.listen(PORT, '0.0.0.0', () => console.log(`🌐 الخادم يعمل على المنفذ ${PORT}`));

process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

if (!process.env.DISCORD_TOKEN) {
    console.error('⚠️ DISCORD_TOKEN غير موجود؛ الخادم يعمل لكن البوت لن يسجّل الدخول.');
} else {
    client.login(process.env.DISCORD_TOKEN).catch((err) => console.error('فشل تسجيل الدخول:', err.message));
}
