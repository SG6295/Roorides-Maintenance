import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

/**
 * part-picture (MAIN-177): serves a part picture from Google Drive to the app.
 *
 * Part pictures live only in Drive. A browser signed into a Google account is refused many
 * of Drive's own image addresses (some widths load, others don't, and it changes from try
 * to try), so the app shows them through this function instead, which reads Drive with the
 * service account.
 *
 *   GET /functions/v1/part-picture?id=<drive file id>&w=<width>
 *
 * Deployed with --no-verify-jwt like every function here, because an <img> cannot send a
 * sign-in header. So it serves ONLY files recorded in part_pictures — never an invoice or a
 * supplier document from the same folder — and the user agreed part pictures may be open to
 * anyone with the link (MAIN-177). A file id never changes its picture, so the answer is
 * cached by the browser for a year.
 */

const WIDTHS = [80, 120, 140, 160, 320, 600, 1600]
const corsHeaders = { 'Access-Control-Allow-Origin': '*' }

// Reused while the function instance stays warm.
let cachedToken: { value: string; expires: number } | null = null

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const url = new URL(req.url)
    const id = url.searchParams.get('id') ?? ''
    const asked = Number(url.searchParams.get('w') ?? 320)
    if (!/^[A-Za-z0-9_-]{10,100}$/.test(id)) return notFound()
    // The smallest allowed width that is at least the one asked for.
    const width = WIDTHS.find(w => w >= asked) ?? WIDTHS[WIDTHS.length - 1]

    if (!(await isPartPicture(id))) return notFound()

    const token = await driveToken()
    const meta = await fetch(
      `https://www.googleapis.com/drive/v3/files/${id}?fields=thumbnailLink,mimeType&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    if (!meta.ok) {
      console.error('Drive metadata failed', meta.status, await meta.text())
      return notFound()
    }
    const { thumbnailLink, mimeType } = await meta.json()

    // Drive's resized copy when it has one ready; right after an upload it may not, so
    // then the file itself (already shrunk to 1600 px by the app).
    let image: Response | null = null
    if (thumbnailLink) {
      const sized = String(thumbnailLink).replace(/=s\d+$/, '') + `=w${width}`
      const r = await fetch(sized, { headers: { Authorization: `Bearer ${token}` } })
      if (r.ok) image = r
    }
    if (!image) {
      const r = await fetch(
        `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (!r.ok) {
        console.error('Drive download failed', r.status)
        return notFound()
      }
      image = r
    }

    return new Response(image.body, {
      headers: {
        ...corsHeaders,
        'Content-Type': image.headers.get('Content-Type') ?? mimeType ?? 'image/jpeg',
        // A fallback to the full file is cached briefly, so the resized copy is used once ready.
        'Cache-Control': thumbnailLink ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      },
    })
  } catch (error) {
    console.error('Error:', error)
    return new Response('Picture unavailable', { status: 500, headers: corsHeaders })
  }
})

function notFound() {
  return new Response('Not found', { status: 404, headers: corsHeaders })
}

/** True only for a Drive file recorded as a part picture. */
async function isPartPicture(id: string): Promise<boolean> {
  const base = Deno.env.get('SUPABASE_URL') ?? ''
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const r = await fetch(
    `${base}/rest/v1/part_pictures?select=id&drive_file_id=eq.${encodeURIComponent(id)}&limit=1`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } },
  )
  if (!r.ok) {
    console.error('part_pictures lookup failed', r.status)
    return false
  }
  const rows = await r.json()
  return Array.isArray(rows) && rows.length > 0
}

async function driveToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value
  const email = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_EMAIL') ?? ''
  const key = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY') ?? ''
  const value = await getAccessToken(await createJWT(email, key))
  cachedToken = { value, expires: Date.now() + 50 * 60_000 }
  return value
}

// ── Service-account sign-in, as in upload-to-drive ─────────────────────────────────
async function createJWT(email: string, privateKey: string): Promise<string> {
  const header = {
    alg: 'RS256',
    typ: 'JWT',
  }

  const now = Math.floor(Date.now() / 1000)
  const payload = {
    iss: email,
    scope: 'https://www.googleapis.com/auth/drive.file',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  }

  // Encode header and payload
  const encodedHeader = base64UrlEncode(JSON.stringify(header))
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const signatureInput = `${encodedHeader}.${encodedPayload}`

  // Import private key
  const keyData = privateKey
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\n/g, '')

  const binaryKey = Uint8Array.from(atob(keyData), c => c.charCodeAt(0))

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binaryKey,
    {
      name: 'RSASSA-PKCS1-v1_5',
      hash: 'SHA-256',
    },
    false,
    ['sign']
  )

  // Sign
  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signatureInput)
  )

  const signature = base64UrlEncode(
    String.fromCharCode(...new Uint8Array(signatureBuffer))
  )

  return `${signatureInput}.${signature}`
}

// Helper function to get access token
async function getAccessToken(jwt: string): Promise<string> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  })

  const data = await response.json()

  // CRITICAL: Check for errors from Google
  if (!response.ok) {
    console.error('Token exchange failed:', {
      status: response.status,
      error: data.error,
      description: data.error_description,
      fullResponse: data
    })
    throw new Error(`Token exchange failed: ${data.error_description || data.error || 'Unknown error'}`)
  }

  if (!data.access_token) {
    console.error('No access token in response:', data)
    throw new Error('No access token in response from Google')
  }

  return data.access_token
}

// Helper function for base64 URL encoding
function base64UrlEncode(str: string): string {
  return btoa(str)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '')
}
