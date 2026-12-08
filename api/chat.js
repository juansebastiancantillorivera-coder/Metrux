module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido.' });
  }

  const apiKey = (process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      error: 'Falta guardar la clave de Groq en Environment Variables de Vercel.'
    });
  }

  if (!apiKey.startsWith('gsk_')) {
    return res.status(400).json({
      error: `Vercel todavía tiene la clave vieja (${apiKey.slice(0, 4)}...). Reemplázala por tu clave gsk_ de Groq y haz Redeploy.`
    });
  }

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  } catch (_) {
    return res.status(400).json({ error: 'JSON inválido en la petición.' });
  }

  const message = String(body.message || '').trim();
  if (!message) {
    return res.status(400).json({ error: 'El mensaje llegó vacío.' });
  }

  const facts = Array.isArray(body.facts) ? body.facts.slice(-20) : [];
  const notes = Array.isArray(body.notes) ? body.notes.slice(-15) : [];
  const rawHistory = Array.isArray(body.history) ? body.history.slice(-10) : [];

  const memoryBlock = [
    facts.length ? `Recuerdos guardados del usuario:\n- ${facts.join('\n- ')}` : '',
    notes.length ? `Notas activas del usuario:\n- ${notes.join('\n- ')}` : ''
  ].filter(Boolean).join('\n\n');

  const systemPrompt = [
    'Eres Metrux, el asistente personal y compañero técnico de programación del usuario.',
    'Habla en español natural, directo y sin frases robóticas ni repetir que eres una IA.',
    'Tus respuestas serán leídas en voz alta en un celular: sé claro y conciso salvo cuando te pidan código completo.',
    'Si te piden código, entrégalo funcional y sin recortes. No inventes capacidades que no tengas.',
    memoryBlock ? `\nCONTEXTO PERSISTENTE DEL USUARIO:\n${memoryBlock}` : ''
  ].filter(Boolean).join('\n');

  const messages = [{ role: 'system', content: systemPrompt }];
  for (const item of rawHistory) {
    if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
    messages.push({
      role: item.sender === 'user' ? 'user' : 'assistant',
      content: item.text.trim()
    });
  }
  messages.push({ role: 'user', content: message });

  async function askGroq(modelName) {
    return fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: modelName,
        messages,
        temperature: 0.7,
        max_tokens: 1024
      })
    });
  }

  try {
    const primaryModel = (process.env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim();
    let apiRes = await askGroq(primaryModel);

    if (apiRes.status === 400 || apiRes.status === 404) {
      apiRes = await askGroq('llama-3.1-8b-instant');
    }

    const data = await apiRes.json().catch(() => ({}));

    if (!apiRes.ok) {
      if (apiRes.status === 429) {
        return res.status(429).json({
          error: 'Límite temporal del nivel gratuito alcanzado. Espera unos segundos y vuelve a intentar.'
        });
      }
      const apiMsg = data?.error?.message || `Error ${apiRes.status} de Groq.`;
      return res.status(apiRes.status).json({ error: apiMsg });
    }

    const replyText = (data?.choices?.[0]?.message?.content || '').trim();
    if (!replyText) {
      return res.status(200).json({
        reply: 'No pude generar una respuesta para eso. Intenta de nuevo.'
      });
    }

    return res.status(200).json({ reply: replyText, action: null });
  } catch (_) {
    return res.status(502).json({
      error: 'No se pudo conectar con Groq desde el servidor de Vercel.'
    });
  }
};
