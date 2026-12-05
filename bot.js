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

// نظام حفظ التحديثات في الذاكرة
let latestUpdate = {
    version: "1.0.0",
    url: "",
    features: "لا يوجد تحديثات حالياً.",
    hasUpdate: false
};

// 1. خادم الويب (للموقع ليسأل عن التحديث ويرسل النبض)
const server = http.createServer((req, res) => {
    // السماح بالوصول من المتصفح (CORS)
    res.setHeader('Access-Control-Allow-Origin', '*');
    
    if (req.url === '/ping') {
        lastPingTime = Date.now();
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Pong!');
    } 
    else if (req.url === '/api/check-update') {
        // الموقع يسأل هنا: هل يوجد تحديث؟
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(latestUpdate));
    } 
    else {
        res.writeHead(404); 
        res.end('Not found');
    }
});

server.listen(process.env.PORT || 3000, () => console.log('🌐 Web Server Ready'));

// 2. أوامر البوت
client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    // أمر نشر تحديث في القناة (ونظام الموقع)
    if (message.content === '!تحديث' || message.content === '!update') {
        await message.reply('📝 أرسل لي رابط التحديث والمميزات في رسالة واحدة.\n*(سيتم عرضها في القناة، وسيظهر تنبيه إجباري لكل من يفتح الموقع).*');
        
        const filter = m => m.author.id === message.author.id;
        const collector = message.channel.createMessageCollector({ filter, max: 1, time: 60000 });

        collector.on('collect', async (msg) => {
            const content = msg.content;
            const lines = content.split('\n');
            const updateUrl = lines[0].trim(); // السطر الأول يعتبر رابط التحميل

            // تحديث الحالة في ذاكرة البوت
            latestUpdate = {
                version: Date.now().toString(),
                url: updateUrl,
                features: content,
                hasUpdate: true
            };

            // إرسال بطاقة الإعلان في ديسكورد
            const embed = {
                color: 0x7c5cff,
                title: '🚀 تحديث جديد متاح الآن!',
                description: content,
                timestamp: new Date(),
                footer: { text: 'Nexora Ultra - نظام التحديثات' }
            };

            const channel = client.channels.cache.get(CHANNEL_ID);
            if (channel) {
                await channel.send({ embeds: [embed] });
                await msg.reply('✅ **تم نشر التحديث في القناة! وسيظهر تنبيه إجباري لمن يفتح الموقع الآن.**');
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
    if (channel) channel.send("✅ **نظام التحديثات الإجبارية جاهز!**\nاكتب `!تحديث` لنشر تحديث جديد.");
});

client.login(process.env.DISCORD_TOKEN);
