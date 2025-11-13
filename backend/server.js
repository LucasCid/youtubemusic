const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;




// Configuración de PostgreSQL (existente)
const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

// Middleware
app.use(cors());
app.use(express.json());

// Middleware de autenticación
// En server.js, reemplaza el middleware de autenticación por esto:
const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Token de acceso requerido' });
  }

  try {
    // Simplemente decodificamos el token sin verificar con Firebase Admin
    const decoded = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());
    req.user = { uid: decoded.user_id, email: decoded.email };
    next();
  } catch (error) {
    console.error('Error decoding token:', error);
    return res.status(403).json({ error: 'Token inválido' });
  }
};

// Ruta de prueba (pública)
app.get('/', (req, res) => {
    res.json({ message: '¡Servidor funcionando!' });
});

// OBTENER todas las canciones DEL USUARIO
app.get('/api/songs', authenticateToken, async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM songs WHERE user_id = $1 ORDER BY created_at DESC',
            [req.user.uid]
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al obtener canciones' });
    }
});

// BUSCAR en YouTube (pública, pero necesita API key)
app.get('/api/search-youtube', async (req, res) => {
    try {
        const { q } = req.query;
        
        if (!q) {
            return res.status(400).json({ error: 'Query parameter is required' });
        }

        const response = await fetch(
            `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=10&q=${encodeURIComponent(q)}&key=${process.env.YOUTUBE_API_KEY}`
        );
        
        const data = await response.json();
        
        if (data.error) {
            return res.status(400).json({ error: 'YouTube API error: ' + data.error.message });
        }

        const songs = data.items.map(item => ({
            videoId: item.id.videoId,
            title: item.snippet.title,
            artist: item.snippet.channelTitle,
            thumbnail: item.snippet.thumbnails.default.url,
            youtube_url: `https://www.youtube.com/watch?v=${item.id.videoId}`
        }));

        res.json(songs);
    } catch (err) {
        console.error('YouTube search error:', err);
        res.status(500).json({ error: 'Error searching YouTube' });
    }
});

// AGREGAR una nueva canción (con user_id)
app.post('/api/songs', authenticateToken, async (req, res) => {
    try {
        const { title, artist, youtube_url, videoId, thumbnail } = req.body;
        
        const finalUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : youtube_url;
        
        const result = await pool.query(
            'INSERT INTO songs (title, artist, youtube_url, thumbnail, user_id) VALUES ($1, $2, $3, $4, $5) RETURNING *',
            [title, artist, finalUrl, thumbnail, req.user.uid]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al agregar canción' });
    }
});

// ELIMINAR una canción (solo del usuario)
app.delete('/api/songs/:id', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query('DELETE FROM songs WHERE id = $1 AND user_id = $2', [id, req.user.uid]);
        res.json({ message: 'Canción eliminada' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al eliminar canción' });
    }
});

// SISTEMA DE FAVORITOS (actualizado con user_id)

// OBTENER canciones favoritas DEL USUARIO
app.get('/api/favorites', authenticateToken, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT s.*, f.id as favorite_id 
            FROM songs s 
            INNER JOIN favorites f ON s.id = f.song_id 
            WHERE f.user_id = $1 
            ORDER BY f.created_at DESC
        `, [req.user.uid]);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al obtener favoritos' });
    }
});

// AGREGAR a favoritos
app.post('/api/favorites', authenticateToken, async (req, res) => {
    try {
        const { song_id } = req.body;

        // Verificar si la canción existe y pertenece al usuario
        const songCheck = await pool.query(
            'SELECT * FROM songs WHERE id = $1 AND user_id = $2',
            [song_id, req.user.uid]
        );

        if (songCheck.rows.length === 0) {
            return res.status(404).json({ error: 'Canción no encontrada' });
        }

        // Verificar si ya existe en favoritos
        const existing = await pool.query(
            'SELECT * FROM favorites WHERE user_id = $1 AND song_id = $2',
            [req.user.uid, song_id]
        );

        if (existing.rows.length > 0) {
            return res.status(400).json({ error: 'La canción ya está en favoritos' });
        }

        const result = await pool.query(
            'INSERT INTO favorites (user_id, song_id) VALUES ($1, $2) RETURNING *',
            [req.user.uid, song_id]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al agregar a favoritos' });
    }
});

// ELIMINAR de favoritos
app.delete('/api/favorites/:id', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query('DELETE FROM favorites WHERE id = $1 AND user_id = $2', [id, req.user.uid]);
        res.json({ message: 'Eliminado de favoritos' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al eliminar de favoritos' });
    }
});

// ELIMINAR de favoritos por song_id
app.delete('/api/favorites/song/:songId', authenticateToken, async (req, res) => {
    try {
        const { songId } = req.params;
        
        await pool.query(
            'DELETE FROM favorites WHERE user_id = $1 AND song_id = $2',
            [req.user.uid, songId]
        );
        res.json({ message: 'Eliminado de favoritos' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al eliminar de favoritos' });
    }
});

// VERIFICAR si una canción es favorita
app.get('/api/favorites/check/:songId', authenticateToken, async (req, res) => {
    try {
        const { songId } = req.params;
        
        const result = await pool.query(
            'SELECT * FROM favorites WHERE user_id = $1 AND song_id = $2',
            [req.user.uid, songId]
        );
        
        res.json({ isFavorite: result.rows.length > 0, favorite: result.rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error al verificar favorito' });
    }
});

app.listen(PORT, () => {
    console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
});