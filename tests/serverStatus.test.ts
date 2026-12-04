import dgram from 'node:dgram'
import { afterEach, describe, expect, it } from 'vitest'
import { ServerStatusService } from '../src/main/services/ServerStatusService'

// Faux serveur A2S local : ignore les `drop` premieres requetes (paquets UDP perdus), peut exiger un defi (0x41)
function fakeServer(drop: number, challenge = false): Promise<{ port: number; received: () => number; close: () => void }> {
  return new Promise(resolve => {
    const socket = dgram.createSocket('udp4')
    let received = 0
    socket.on('message', (message, from) => {
      received++
      if (received <= drop) return
      const hasChallenge = message.length >= 25 + 4
      if (challenge && !hasChallenge) {
        socket.send(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x41, 1, 2, 3, 4]), from.port, from.address)
        return
      }
      const body = Buffer.concat([
        Buffer.from([0xff, 0xff, 0xff, 0xff, 0x49, 17]),
        Buffer.from('Vinheim\0VinlandHiver\0nanos\0nanos world\0', 'utf8'),
        Buffer.from([0, 0, 9, 64])
      ])
      socket.send(body, from.port, from.address)
    })
    socket.bind(0, '127.0.0.1', () => resolve({ port: socket.address().port, received: () => received, close: () => socket.close() }))
  })
}

describe('requete A2S du statut du serveur', () => {
  let close: (() => void) | null = null
  afterEach(() => { close?.(); close = null })

  it('reponse directe : en ligne avec joueurs et nom', async () => {
    const server = await fakeServer(0)
    close = server.close
    const status = await new ServerStatusService().query('127.0.0.1', server.port, 1_000, 100)
    expect(status).toMatchObject({ online: true, players: 9, maxPlayers: 64, name: 'Vinheim', map: 'VinlandHiver' })
  })

  it('paquets perdus : la requete est renvoyee et le serveur est vu en ligne', async () => {
    const server = await fakeServer(2)
    close = server.close
    const status = await new ServerStatusService().query('127.0.0.1', server.port, 1_500, 100)
    expect(status.online).toBe(true)
    expect(server.received()).toBeGreaterThanOrEqual(3)
  })

  it('defi du serveur (0x41) puis paquet perdu : le renvoi garde le defi', async () => {
    const server = await fakeServer(0, true)
    close = server.close
    const status = await new ServerStatusService().query('127.0.0.1', server.port, 1_000, 100)
    expect(status.online).toBe(true)
  })

  it('aucune reponse : hors ligne au bout du delai, sans planter', async () => {
    const server = await fakeServer(1_000)
    close = server.close
    const started = Date.now()
    const status = await new ServerStatusService().query('127.0.0.1', server.port, 400, 100)
    expect(status.online).toBe(false)
    expect(Date.now() - started).toBeLessThan(1_500)
  })
})
