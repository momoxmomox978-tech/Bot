const { Client, GatewayIntentBits } = require('discord.js');
const http = require('http');
require('dotenv').config();

const client = new Client({ 
    intents: [
        GatewayIntentBits.Guilds, 
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent 
    ] 
});

const CHANNEL_ID = '1578874628061921413'; 
let lastPingTime = Date.now(); 

// الحالة الافتراضية
let latestUpdate = { hasUpdate: false, url: "", features: "" };

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'text/javascript'); // مهم لطريقة JSONP

    if (req.url === '/ping') {
        lastPingTime = Date.now();
        res.writeHead(200); res.end(JSON.stringify({ status: "ok" }));
    } 
    else if (req.url.startsWith('/api/check-update')) {
        console.log("🔍 الموقع يسأل: هل يوجد تحديث؟");
        res.writeHead(200); 
        // الرد على الموقع بطريقة JSONP
        res.end(`handleUpdateData(${JSON.stringify(latestUpdate)});`);
    } 
    else {
        res.writeHead(404); res.end();
    }
});

server.listen(process.env.PORT || 3000, () => console.log('🌐 Web Server Ready'));

client.on('messageCreate', async (message) => {
    if (message.author.bot) return;
    if (message.content === '!تحديث' || message.content === '!update') {
        await message.reply('📝 أرسل لي الرابط والمميزات في رسالة واحدة.');
        const collector = message.channel.createMessageCollector({ filter: m => m.author.id === message.author.id, max: 1, time: 60000 });
        collector.on('collect', async (msg) => {
            const content = msg.content;
            latestUpdate = { hasUpdate: true, url: content.split('\n')[0].trim(), features: content };
            await msg.reply('✅ تم النشر! الموقع الآن سيعرض التحديث لأي شخص يفتحه.');
            client.channels.cache.get(CHANNEL_ID)?.send({ embeds: [{ color: 0x7c5cff, title: '🚀 تحديث جديد!', description: content }] });
        });
    }
});

client.once('ready', () => console.log(`✅ Bot Ready: ${client.user.tag}`));
if (!process.env.DISCORD_TOKEN) {
    console.error('❌ DISCORD_TOKEN غير موجود في المتغيرات (Variables). الخادم يعمل لكن البوت غير متصل.');
} else {
    client.login(process.env.DISCORD_TOKEN).catch(err => console.error('❌ فشل تسجيل الدخول:', err.message));
}
process.on('unhandledRejection', err => console.error('Unhandled:', err));
