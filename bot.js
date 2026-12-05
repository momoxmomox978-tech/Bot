const { Client, GatewayIntentBits } = require('discord.js');
require('dotenv').config();

const client = new Client({ 
    intents: [
        GatewayIntentBits.Guilds, 
        GatewayIntentBits.GuildMessages, 
        
    ] 
});

const CHANNEL_ID = '1578874628061921413'; 

client.once('ready', () => {
    console.log(`✅ البوت شغال الآن باسم: ${client.user.tag}`);
    const channel = client.channels.cache.get(CHANNEL_ID);
    if (channel) {
        channel.send("✅ **مرحباً! البوت تم تشغيله بنجاح وهو الآن يراقب التحديثات اليومية.**");
    } else {
        console.log("⚠️ لم يتم العثور على القناة، تأكد من رقم القناة (Channel ID).");
    }
});

setInterval(async () => {
    const channel = client.channels.cache.get(CHANNEL_ID);
    if (channel) {
        channel.send("🔔 **تنبيه يومي:** لا يوجد تحديث جديد للتوكن اليوم.");
    }
}, 24 * 60 * 60 * 1000); 

client.login(process.env.DISCORD_TOKEN);
