'use strict';

// Adapter layer: retains bot.js's existing HTTP routes while running them through
// Express middleware. This avoids rewriting or dropping any existing API feature.
const http = require('http');
const nativeCreateServer = http.createServer.bind(http);
const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const { EmbedBuilder, PermissionsBitField } = require('discord.js');

// bot.js calls http.createServer(handler). Wrap its existing handler in Express,
// but use the native server constructor to avoid Express's app.listen recursion.
http.createServer = (legacyHandler) => {
    if (typeof legacyHandler !== 'function') {
        return nativeCreateServer(legacyHandler);
    }

    const app = express();
    // Railway forwards through one trusted proxy; this gives express-rate-limit
    // the visitor IP rather than treating all visitors as the proxy itself.
    app.set('trust proxy', 1);

    app.use(morgan((tokens, req, res) => {
        // Never write token/signature query values to Railway logs.
        const safeUrl = String(req.url || '').replace(/([?&](?:token|signature)=)[^&]*/gi, '$1[REDACTED]');
        return [
            tokens.method(req, res),
            safeUrl,
            tokens.status(req, res),
            `${tokens['response-time'](req, res)} ms`,
        ].join(' ');
    }));
    app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
    app.use(rateLimit({
        windowMs: 60 * 1000,
        limit: 60,
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req) => req.method === 'OPTIONS',
        message: { error: 'too_many_requests', message: 'طلبات كثيرة جداً. حاول لاحقاً.' },
    }));

    // Handle CORS preflight before the legacy in-memory flood limiter so OPTIONS
    // never consumes the API request budget. Preserve the existing cookie-route
    // allowlist policy from bot.js.
    app.use((req, res, next) => {
        if (req.method !== 'OPTIONS') return next();

        const origin = req.headers.origin;
        let pathname = '';
        try {
            pathname = new URL(req.url, 'http://localhost').pathname;
        } catch {}
        const cookieRoute = ['/api/login', '/api/session', '/api/logout'].includes(pathname);
        const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

        if (!cookieRoute) {
            res.setHeader('Access-Control-Allow-Origin', '*');
        } else if (origin && allowedOrigins.includes(origin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Access-Control-Allow-Credentials', 'true');
            res.setHeader('Vary', 'Origin');
        } else {
            res.setHeader('Access-Control-Allow-Origin', '*');
        }
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, X-Device-Id');
        res.setHeader('Access-Control-Max-Age', '86400');
        return res.status(204).end();
    });

    app.use((req, res) => legacyHandler(req, res));
    return nativeCreateServer(app);
};

const bot = require('./bot');

// !قناة_الحالة is an alias for the existing status command (which already
// reports the configured channel ID).
bot.commands['قناة_الحالة'] = bot.commands['حالة'];
bot.commands.channel_status = bot.commands['حالة'];

// Keep a small in-memory audit trail of successful update publications.
const updateHistory = [];
for (const commandName of ['تحديث', 'update']) {
    const original = bot.commands[commandName];
    bot.commands[commandName] = async (message, args) => {
        const previousUpdateId = bot.state.updateId;
        await original(message, args);
        if (bot.state.updateId && bot.state.updateId !== previousUpdateId) {
            updateHistory.unshift({
                at: bot.state.publishedAt || Date.now(),
                url: bot.state.url || '',
                features: bot.state.features || '',
                by: message.author.tag,
            });
            if (updateHistory.length > 20) updateHistory.length = 20;
        }
    };
}

const canManage = (message) => Boolean(
    (process.env.DEVELOPER_ID && message.author.id === process.env.DEVELOPER_ID) ||
    (message.member && message.member.permissions.has(PermissionsBitField.Flags.Administrator))
);

const historyCommand = async (message) => {
    if (!canManage(message)) {
        return message.reply({ content: 'هذا الأمر متاح فقط للمسؤولين أو المطور.', allowedMentions: { repliedUser: false } });
    }
    const lines = updateHistory.slice(0, 10).map((entry) => {
        const when = `<t:${Math.floor(entry.at / 1000)}:F>`;
        const url = entry.url ? ` — ${entry.url}` : '';
        const features = entry.features ? `\n${entry.features}` : '';
        return `• ${when} — **${entry.by}**${url}${features}`;
    });
    const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('🗒️ سجل التحديثات')
        .setDescription(lines.join('\n\n').slice(0, 4000) || 'لا توجد تحديثات منشورة منذ تشغيل البوت.')
        .setTimestamp();
    return message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } });
};
bot.commands['سجل_التحديثات'] = historyCommand;
bot.commands.update_history = historyCommand;

// !تنظيف already exists in bot.js and remains protected by its existing admin wrapper.
