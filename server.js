const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const fetch = require('node-fetch');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const serpapi = require('serpapi').google;

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const SECRET_KEY = process.env.SECRET_KEY || 'wisdom-secret-key-change-this';
const ADMIN_CODE = 'wisdom+17@';

// Middleware
app.use(cors({
  origin: '*',
  credentials: true
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.static('public'));

// Stockage en mémoire
let users = [
  // Utilisateur admin par défaut
  {
    id: 1,
    name: "Administrateur",
    email: "admin@wisdom.ai",
    password: "$2b$10$example_hashed_password", // À changer
    role: "admin",
    settings: {
      theme: "dark",
      model: "mistral-large-latest",
      temperature: 70,
      voice: "default",
      ttsEnabled: true
    }
  }
];
let conversations = [];
let files = [];

// Ta clé API secrète
const MISTRAL_API_KEY = process.env.MISTRAL_API_KEY;
const SERPAPI_KEY = process.env.SERPAPI_KEY; // Pour recherche web

// Middleware d'authentification
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) return res.sendStatus(401);
  
  jwt.verify(token, SECRET_KEY, (err, user) => {
    if (err) return res.sendStatus(403);
    req.user = user;
    next();
  });
};

// Routes publiques
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', message: 'Wisdom AI est en ligne' });
});

// Inscription
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Tous les champs sont requis' });
    }
    
    if (users.find(u => u.email === email)) {
      return res.status(400).json({ error: 'Email déjà utilisé' });
    }
    
    const hashedPassword = await bcrypt.hash(password, 10);
    
    const user = {
      id: Date.now(),
      name,
      email,
      password: hashedPassword,
      role: 'user',
      settings: {
        theme: 'light',
        model: 'mistral-medium-latest',
        temperature: 70,
        voice: 'default',
        ttsEnabled: false
      },
      createdAt: new Date().toISOString()
    };
    
    users.push(user);
    
    const token = jwt.sign({ id: user.id, email: user.email }, SECRET_KEY);
    
    res.status(201).json({ 
      token, 
      user: { id: user.id, name: user.name, email: user.email, role: user.role } 
    });
    
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Connexion
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({ error: 'Email et mot de passe requis' });
    }
    
    const user = users.find(u => u.email === email);
    if (!user) {
      return res.status(400).json({ error: 'Email ou mot de passe incorrect' });
    }
    
    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
      return res.status(400).json({ error: 'Email ou mot de passe incorrect' });
    }
    
    const token = jwt.sign({ id: user.id, email: user.email }, SECRET_KEY);
    
    res.json({ 
      token, 
      user: { id: user.id, name: user.name, email: user.email, role: user.role } 
    });
    
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Authentification admin
app.post('/api/auth/admin', (req, res) => {
  try {
    const { code } = req.body;
    
    if (code === ADMIN_CODE) {
      const token = jwt.sign({ admin: true }, SECRET_KEY);
      res.json({ token, isAdmin: true });
    } else {
      res.status(401).json({ error: 'Code admin incorrect' });
    }
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Routes protégées
app.use('/api/protected', authenticateToken);

// Recherche web
app.post('/api/protected/search', async (req, res) => {
  try {
    const { query } = req.body;
    
    if (!SERPAPI_KEY) {
      return res.status(500).json({ error: 'Recherche web non configurée' });
    }
    
    const response = await serpapi.json({
      q: query,
      api_key: SERPAPI_KEY,
      num: 5
    });
    
    const results = response.organic_results?.map(result => ({
      title: result.title,
      snippet: result.snippet,
      link: result.link
    })) || [];
    
    res.json({ results });
    
  } catch (error) {
    res.status(500).json({ error: 'Erreur de recherche' });
  }
});

// Chat avec IA + recherche web
app.post('/api/protected/chat', async (req, res) => {
  try {
    const { messages, model, temperature, enableWebSearch = false } = req.body;
    
    if (!messages || !Array.isArray(messages)) {
      return res.status(400).json({ error: 'Messages requis' });
    }
    
    let finalMessages = [...messages];
    
    // Recherche web si activée
    if (enableWebSearch && SERPAPI_KEY) {
      const lastMessage = messages[messages.length - 1];
      if (lastMessage && lastMessage.content) {
        try {
          const searchResponse = await serpapi.json({
            q: lastMessage.content,
            api_key: SERPAPI_KEY,
            num: 3
          });
          
          const searchResults = searchResponse.organic_results?.slice(0, 3).map(r => 
            `Titre: ${r.title}\nDescription: ${r.snippet}\nURL: ${r.link}`
          ).join('\n\n');
          
          if (searchResults) {
            finalMessages = [
              ...messages.slice(0, -1),
              {
                role: "user",
                content: `${lastMessage.content}\n\nInformations récentes trouvées:\n${searchResults}`
              }
            ];
          }
        } catch (searchError) {
          console.error('Erreur recherche web:', searchError);
        }
      }
    }
    
    // Appel à Mistral
    const response = await fetch('https://api.mistral.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${MISTRAL_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: model || "mistral-medium-latest",
        messages: finalMessages,
        temperature: (temperature || 70) / 100,
        max_tokens: 2048
      })
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Erreur API Mistral: ${response.status} - ${errorText}`);
    }
    
    const data = await response.json();
    const aiResponse = data.choices[0].message.content;
    
    res.json({ response: aiResponse });
    
  } catch (error) {
    console.error('Erreur serveur:', error);
    res.status(500).json({ error: 'Erreur interne du serveur' });
  }
});

// Profil utilisateur
app.get('/api/protected/profile', (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  if (!user) return res.sendStatus(404);
  
  const { password, ...userWithoutPassword } = user;
  res.json(userWithoutPassword);
});

app.put('/api/protected/profile', async (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  if (!user) return res.sendStatus(404);
  
  const { name, email, newPassword, currentPassword } = req.body;
  
  if (name) user.name = name;
  if (email) user.email = email;
  
  if (newPassword && currentPassword) {
    const validPassword = await bcrypt.compare(currentPassword, user.password);
    if (!validPassword) {
      return res.status(400).json({ error: 'Mot de passe actuel incorrect' });
    }
    user.password = await bcrypt.hash(newPassword, 10);
  }
  
  const { password, ...userWithoutPassword } = user;
  res.json(userWithoutPassword);
});

// Paramètres
app.get('/api/protected/settings', (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  if (!user) return res.sendStatus(404);
  
  res.json(user.settings || {});
});

app.put('/api/protected/settings', (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  if (!user) return res.sendStatus(404);
  
  user.settings = { ...user.settings, ...req.body };
  res.json(user.settings);
});

// Conversations
app.get('/api/protected/conversations', (req, res) => {
  const userConversations = conversations.filter(c => c.userId === req.user.id);
  res.json(userConversations);
});

app.post('/api/protected/conversations', (req, res) => {
  const { title, messages, isEphemeral = false } = req.body;
  
  const conversation = {
    id: Date.now(),
    userId: req.user.id,
    title: title || 'Nouvelle conversation',
    messages: messages || [],
    isEphemeral,
    timestamp: new Date().toISOString()
  };
  
  if (!isEphemeral) {
    conversations.push(conversation);
  }
  
  res.status(201).json(conversation);
});

app.put('/api/protected/conversations/:id', (req, res) => {
  const id = parseInt(req.params.id);
  const conversation = conversations.find(c => c.id === id && c.userId === req.user.id);
  
  if (!conversation) return res.sendStatus(404);
  
  conversation.messages = req.body.messages || conversation.messages;
  conversation.timestamp = new Date().toISOString();
  
  res.json(conversation);
});

app.delete('/api/protected/conversations/:id', (req, res) => {
  const id = parseInt(req.params.id);
  const index = conversations.findIndex(c => c.id === id && c.userId === req.user.id);
  
  if (index === -1) return res.sendStatus(404);
  
  conversations.splice(index, 1);
  res.sendStatus(204);
});

// Fichiers
app.post('/api/protected/files', (req, res) => {
  const { name, content, type, size } = req.body;
  
  const file = {
    id: Date.now(),
    userId: req.user.id,
    name,
    content,
    type,
    size,
    timestamp: new Date().toISOString()
  };
  
  files.push(file);
  res.status(201).json(file);
});

app.get('/api/protected/files', (req, res) => {
  const userFiles = files.filter(f => f.userId === req.user.id);
  res.json(userFiles);
});

app.delete('/api/protected/files/:id', (req, res) => {
  const id = parseInt(req.params.id);
  const index = files.findIndex(f => f.id === id && f.userId === req.user.id);
  
  if (index === -1) return res.sendStatus(404);
  
  files.splice(index, 1);
  res.sendStatus(204);
});

// Administration
app.get('/api/protected/admin/users', (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  if (!user || user.role !== 'admin') {
    return res.status(403).json({ error: 'Accès refusé' });
  }
  
  const usersWithoutPasswords = users.map(u => {
    const { password, ...userWithoutPassword } = u;
    return userWithoutPassword;
  });
  
  res.json(usersWithoutPasswords);
});

app.delete('/api/protected/admin/users/:id', (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  if (!user || user.role !== 'admin') {
    return res.status(403).json({ error: 'Accès refusé' });
  }
  
  const id = parseInt(req.params.id);
  const index = users.findIndex(u => u.id === id);
  
  if (index === -1) return res.sendStatus(404);
  
  users.splice(index, 1);
  res.sendStatus(204);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Serveur Wisdom AI démarré sur http://0.0.0.0:${PORT}`);
  console.log(`🧪 Testez l'API : http://localhost:${PORT}/api/health`);
});
