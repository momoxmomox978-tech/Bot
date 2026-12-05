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

// الحالة الافتراضية (لا يوجد تحديث)
let latestUpdate = {
    hasUpdate: false,
    url: "",
    features: "لا يوجد تحديثات حالياً."
};

// 1. خادم الويب (الذي يرد على الموقع)
const server = http.createServer((req, res) => {
    // السماح للمتصفح بالاتصال (CORS)
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    if (req.url === '/ping') {
        lastPingTime = Date.now();
        res.writeHead(200);
        res.end(JSON.stringify({ status: "ok", message: "Pong" }));
    } 
    else if (req.url === '/api/check-update') {
        res.writeHead(200);
        res.end(JSON.stringify(latestUpdate));
    } 
    else {
        res.writeHead(404);
        res.end(JSON.stringify({ error: "Not found" }));
    }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🌐 Web Server is running on port ${PORT}`);
});

// 2. أوامر البوت
client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    if (message.content === '!تحديث' || message.content === '!update') {
        await message.reply('📝 أرسل لي رابط التحديث والمميزات في رسالة واحدة.');
        
        const filter = m => m.author.id === message.author.id;
        const collector = message.channel.createMessageCollector({ filter, max: 1, time: 60000 });

        collector.on('collect', async (msg) => {
            const content = msg.content;
            const lines = content.split('\n');
            
            // حفظ التحديث في الذاكرة
            latestUpdate = {
                hasUpdate: true,
                url: lines[0].trim(),
                features: content
            };

            const embed = {
                color: 0x7c5cff,
                title: '🚀 تحديث جديد متاح الآن!',
                description: content,
                timestamp: new Date(),
                footer: { text: 'Nexora Ultra' }
            };

            const channel = client.channels.cache.get(CHANNEL_ID);
            if (channel) {
                await channel.send({ embeds: [embed] });
                await msg.reply('✅ **تم النشر! سيظهر تنبيه إجباري لكل من يفتح الموقع.**');
            }
        });
    }
});

// 3. التنبيه اليومي (إذا لم يستقبل إشارة من الموقع)
setInterval(async () => {
    const now = Date.now();
    const hoursSinceLastPing = (now - lastPingTime) / (1000 * 60 * 60);
    if (hoursSinceLastPing >= 24) {
        const channel = client.channels.cache.get(CHANNEL_ID);
        if (channel) channel.send("⚠️ **تنبيه:** مرت 24 ساعة دون استلام إشارة من الموقع!");
        lastPingTime = now; 
    }
}, 60 * 60 * 1000); 

client.once('ready', () => {
    console.log(`✅ البوت شغال: ${client.user.tag}`);
    const channel = client.channels.cache.get(CHANNEL_ID);
    if (channel) channel.send("✅ **البوت شغال ونظام التحديثات جاهز!**");
});

client.login(process.env.DISCORD_TOKEN);
