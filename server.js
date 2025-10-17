require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const { Server } = require('socket.io');
const http = require('http');
const fetch = require('node-fetch');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
app.use('/webhook', express.urlencoded({ extended: true }));

// Modelos MongoDB
const Message = mongoose.model('Message', new mongoose.Schema({
    from: String,
    to: String,
    body: String,
    sessionId: String,
    messageId: String,
    timestamp: { type: Date, default: Date.now }
}));

const Session = mongoose.model('Session', new mongoose.Schema({
    sessionId: String,
    phone: String,
    createdAt: { type: Date, default: Date.now }
}));

// Conexión a MongoDB
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('✅ MongoDB conectado'))
    .catch(err => console.error('❌ Error MongoDB:', err));

// Cache de mensajes procesados
const processedMessages = new Set();
setInterval(() => processedMessages.clear(), 5 * 60 * 1000);

// Ruta de prueba
app.get('/', (req, res) => {
    res.send('✅ Backend WhatsApp corriendo correctamente');
});

// Socket.IO
io.on('connection', socket => {
    console.log('🟢 Cliente conectado:', socket.id);

    socket.on('register', sessionId => {
        socket.join(sessionId);
    });

    socket.on('send_message', async ({ sessionId, message, timestamp }) => {
        const phone = process.env.SINGLE_PHONE_NUMBER;
        const messageId = `web_${timestamp}_${sessionId}`;
        const body = `[id:${sessionId}] ${message}`;

        try {
            const exists = await Message.findOne({ messageId });
            if (exists) return;

            await Message.create({ from: 'web', to: phone, body, sessionId, messageId });

            await Session.updateOne({ phone }, { phone, sessionId }, { upsert: true });

            const response = await fetch(`https://api.ultramsg.com/${process.env.INSTANCE_ID}/messages/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    token: process.env.TOKEN,
                    to: phone,
                    body
                })
            });

            const data = await response.json();
            console.log('📩 UltraMsg:', data);

        } catch (err) {
            console.error('❌ Error al enviar mensaje:', err);
        }
    });

    app.post('/webhook', async (req, res) => {
        const { data } = req.body;
        if (!data || data.type !== 'chat') return res.sendStatus(200);

        const from = data.from;
        const body = data.body;
        const messageId = data.id || `${from}_${Date.now()}`;

        if (processedMessages.has(messageId)) return res.sendStatus(200);
        processedMessages.add(messageId);

        try {
            const match = body.match(/\[id:(.*?)\]/);
            if (match) {
                const sessionId = match[1];
                await Session.updateOne({ phone: from }, { sessionId, phone: from }, { upsert: true });
            }

            const session = await Session.findOne({ phone: from });
            if (!session) return res.sendStatus(200);

            const existingMessage = await Message.findOne({ messageId });
            if (existingMessage) return res.sendStatus(200);

            await Message.create({ from, to: 'web', body, sessionId: session.sessionId, messageId });

            let cleanMessage = body.replace(/\[id:.*?\]\s*/, '').trim() || "¿En qué puedo ayudarte?";

            io.to(session.sessionId).emit("new_message", {
                from,
                message: cleanMessage,
                timestamp: new Date(),
                messageId
            });

        } catch (error) {
            console.error("❌ Error en webhook:", error);
        }

        res.send("OK");
    });

    // Debug endpoints
    app.get('/debug/sessions', async (req, res) => {
        try {
            const sessions = await Session.find({});
            res.json(sessions);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    app.get('/debug/messages', async (req, res) => {
        try {
            const messages = await Message.find({}).sort({ timestamp: -1 }).limit(20);
            res.json(messages);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    app.post('/debug/clear-cache', (req, res) => {
        processedMessages.clear();
        res.json({ message: 'Cache limpiado exitosamente' });
    });
});

// Iniciar servidor
server.listen(process.env.PORT, () => {
    console.log(`🚀 Servidor corriendo en http://localhost:${process.env.PORT}`);
});
