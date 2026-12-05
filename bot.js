const { Client, GatewayIntentBits } = require('discord.js');
const http = require('http');
require('dotenv').config();

const client = new Client({ 
    intents: [
        GatewayIntentBits.Guilds, 
        GatewayIntentBits.GuildMessages
    ] 
});

const CHANNEL_ID = '1578874628061921413'; 
let lastPingTime = Date.now(); 

// خادم الويب لاستقبال إشارات الموقع
const server = http.createServer((req, res) => {
    // للسماح للمتصفح بالاتصال (CORS)
    res.setHeader('Access-Control-Allow-Origin', '*');
    
    if (req.url === '/ping') {
        lastPingTime = Date.now();
        console.log('✅ تم استلام إشارة (Ping) من الموقع');
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Pong! Token is updated.');
    } else {
        res.writeHead(404);
        res.end('Not found');
    }
});

server.listen(process.env.PORT || 3000, () => {
    console.log('🌐 خادم الويب يعمل على المنفذ 3000');
});

// فحص يومي للنبض
setInterval(async () => {
    const now = Date.now();
    const hoursSinceLastPing = (now - lastPingTime) / (1000 * 60 * 60);

    if (hoursSinceLastPing >= 24) {
        const channel = client.channels.cache.get(CHANNEL_ID);
        if (channel) {
            channel.send("⚠️ **تنبيه:** مرت 24 ساعة دون استلام إشارة من الموقع. يرجى التأكد من تحديث التوكن.");
        }
        lastPingTime = now; 
    }
}, 60 * 60 * 1000); 

client.once('ready', () => {
    console.log(`✅ البوت شغال الآن باسم: ${client.user.tag}`);
    const channel = client.channels.cache.get(CHANNEL_ID);
    if (channel) {
        channel.send("✅ **تم تحديث البوت ليعمل كخادم إشارات (Ping Server).**");
    }
});

client.login(process.env.DISCORD_TOKEN);
