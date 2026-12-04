import dgram from 'node:dgram'
import type { ServerStatus } from '../../shared/contracts'

// Requete A2S_INFO (protocole Steam) sur le port de requete nanos world (query_port du Config.toml).
const HEADER = Buffer.from([0xff, 0xff, 0xff, 0xff])
const INFO_REQUEST = Buffer.concat([HEADER, Buffer.from('TSource Engine Query\0', 'ascii')])

function readCString(buffer: Buffer, offset: number): [string, number] {
  let end = offset
  while (end < buffer.length && buffer[end] !== 0) end++
  return [buffer.toString('utf8', offset, end), end + 1]
}

// body = reponse apres les 4 octets 0xFF et le type 0x49
export function parseA2SInfo(body: Buffer): { name: string; map: string; players: number; maxPlayers: number } {
  const [name, afterName] = readCString(body, 1) // octet 0 = version du protocole
  const [map, afterMap] = readCString(body, afterName)
  let [, offset] = readCString(body, afterMap) // dossier
  ;[, offset] = readCString(body, offset) // jeu
  offset += 2 // app id
  return { name, map, players: body[offset] ?? 0, maxPlayers: body[offset + 1] ?? 0 }
}

// UDP ne garantit rien : un seul paquet perdu (wifi, box, routeur charge) suffisait a afficher « hors ligne ».
// La requete est donc renvoyee toutes les resendEveryMs tant qu'aucune reponse n'est arrivee (meme socket, la
// premiere reponse gagne), dans la limite de timeoutMs.
export const RESEND_EVERY_MS = 700

export class ServerStatusService {
  query(host: string, port: number, timeoutMs = 2_500, resendEveryMs = RESEND_EVERY_MS): Promise<ServerStatus> {
    return new Promise(resolve => {
      const socket = dgram.createSocket('udp4')
      const started = Date.now()
      let done = false
      const offline: ServerStatus = { online: false, players: 0, maxPlayers: 0, latency: 0, message: 'Le serveur ne répond pas.' }
      const finish = (status: ServerStatus): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        clearInterval(resend)
        try { socket.close() } catch { /* deja ferme */ }
        resolve(status)
      }
      const timer = setTimeout(() => finish(offline), timeoutMs)
      // request = derniere requete envoyee (avec le defi du serveur s'il en a donne un)
      let request = INFO_REQUEST
      const resend = setInterval(() => { if (!done) socket.send(request, port, host, () => undefined) }, resendEveryMs)
      socket.on('error', () => finish(offline))
      socket.on('message', message => {
        if (message.length < 5) return
        const type = message[4]
        const body = message.subarray(5)
        if (type === 0x41) {
          // Defi : renvoyer la requete suivie des 4 octets recus
          request = Buffer.concat([INFO_REQUEST, body.subarray(0, 4)])
          socket.send(request, port, host, () => undefined)
          return
        }
        if (type !== 0x49) return
        try {
          const info = parseA2SInfo(body)
          finish({ online: true, ...info, latency: Date.now() - started, message: 'Les portes de Vinheim sont ouvertes.' })
        } catch {
          finish({ online: true, players: 0, maxPlayers: 0, latency: Date.now() - started, message: 'Serveur en ligne.' })
        }
      })
      socket.send(INFO_REQUEST, port, host, error => { if (error) finish(offline) })
    })
  }
}
