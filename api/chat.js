module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      error: 'Falta configurar GEMINI_API_KEY en las variables de entorno de Vercel.'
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

  const contents = [];
  for (const item of rawHistory) {
    if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
    const role = item.sender === 'user' ? 'user' : 'model';
    if (contents.length === 0 && role === 'model') continue;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts[0].text += '\n' + item.text.trim();
    } else {
      contents.push({ role, parts: [{ text: item.text.trim() }] });
    }
  }

  const lastMsg = contents[contents.length - 1];
  if (lastMsg && lastMsg.role === 'user') {
    lastMsg.parts[0].text += '\n' + message;
  } else {
    contents.push({ role: 'user', parts: [{ text: message }] });
  }

  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
  const isVertexKey = apiKey.startsWith('AQ.');

  const endpoint = isVertexKey
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  async function callGemini(useSearchTool) {
    const payload = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 1024
      }
    };
    if (useSearchTool) {
      payload.tools = [isVertexKey ? { googleSearch: {} } : { google_search: {} }];
    }
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  try {
    let apiRes = await callGemini(true);

    if (apiRes.status === 400) {
      apiRes = await callGemini(false);
    }

    const data = await apiRes.json().catch(() => ({}));

    if (!apiRes.ok) {
      if (apiRes.status === 429) {
        return res.status(429).json({
          error: 'Límite temporal gratuito alcanzado. Espera unos segundos y vuelve a intentar.'
        });
      }
      const apiMsg = data?.error?.message || `Error ${apiRes.status} desde el servidor de Google.`;
      return res.status(apiRes.status).json({ error: apiMsg });
    }

    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const replyText = parts
      .filter(p => typeof p.text === 'string' && !p.thought)
      .map(p => p.text)
      .join('')
      .trim();

    if (!replyText) {
      return res.status(200).json({
        reply: 'No pude generar una respuesta para eso. Intenta formularlo de otra manera.'
      });
    }

    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
    const firstWeb = chunks.find(c => c?.web?.uri);
    const action = firstWeb
      ? { url: firstWeb.web.uri, label: `Fuente: ${firstWeb.web.title || 'Ver resultado'}` }
      : null;

    return res.status(200).json({ reply: replyText, action });
  } catch (_) {
    return res.status(502).json({
      error: 'No se pudo conectar con Google desde el servidor de Vercel.'
    });
  }
};
