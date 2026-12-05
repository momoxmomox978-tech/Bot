const { Client, GatewayIntentBits } = require('discord.js');
const http = require('http');
require('dotenv').config();

const client = new Client({ 
    intents: [
        GatewayIntentBits.Guilds, 
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent // لقراءة أوامر التحديث
    ] 
});

const CHANNEL_ID = '1578874628061921413'; // معرف قناتك
let lastPingTime = Date.now(); 

// 1. خادم الويب (لاستقبال إشارات الموقع)
const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/ping') {
        lastPingTime = Date.now();
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Pong! Token is updated.');
    } else {
        res.writeHead(404);
        res.end('Not found');
    }
});

server.listen(process.env.PORT || 3000, () => {
    console.log('🌐 Web Server is running on port 3000');
});

// 2. أمر التحديث (!تحديث أو !update)
client.on('messageCreate', async (message) => {
    // تجاهل رسائل البوتات
    if (message.author.bot) return;

    // التحقق من الأمر
    if (message.content === '!تحديث' || message.content === '!update') {
        await message.reply('📝 **أنت الآن في وضع الإعلان عن تحديث جديد.**\nأرسل لي رسالة واحدة تحتوي على:\n1. رابط التحديث\n2. المميزات (اكتبها كنقاط)\n\n*مثال:*\nhttps://example.com/download\n- تم إصلاح الأخطاء\n- إضافة ميزة جديدة');
        
        // ننتظر رسالة المستخدم التالية (لمدة دقيقة كحد أقصى)
        const filter = m => m.author.id === message.author.id;
        const collector = message.channel.createMessageCollector({ filter, max: 1, time: 60000 });

        collector.on('collect', async (msg) => {
            const content = msg.content;
            
            // إنشاء بطاقة إعلان جميلة (Embed)
            const embed = {
                color: 0x7c5cff,
                title: '🚀 تحديث جديد متاح الآن!',
                description: content,
                timestamp: new Date(),
                footer: { text: 'Nexora Ultra - نظام التحديثات' }
            };

            // إرسال الإعلان في القناة
            const channel = client.channels.cache.get(CHANNEL_ID);
            if (channel) {
                await channel.send({ embeds: [embed] });
                await msg.reply('✅ **تم نشر التحديث بنجاح في القناة!**');
            } else {
                await msg.reply('⚠️ لم يتم العثور على القناة المحددة.');
            }
        });
    }
});

// 3. التنبيه اليومي (إذا لم يستقبل إشارة من الموقع لمدة 24 ساعة)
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

// 4. عند تشغيل البوت
client.once('ready', () => {
    console.log(`✅ البوت شغال الآن باسم: ${client.user.tag}`);
    const channel = client.channels.cache.get(CHANNEL_ID);
    if (channel) {
        channel.send("✅ **تم تفعيل نظام التحديثات!**\nاكتب `!تحديث` لنشر تحديث جديد في القناة.");
    }
});

client.login(process.env.DISCORD_TOKEN);
