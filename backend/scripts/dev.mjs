import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const frontendDir = resolve(backendDir, '..', 'frontend')
const apiCli = resolve(backendDir, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const viteCli = resolve(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js')

for (const [name, path] of [['backend', apiCli], ['frontend', viteCli]]) {
  if (!existsSync(path)) {
    console.error(`Missing ${name} dependencies. Run npm.cmd install in the ${name} folder first.`)
    process.exit(1)
  }
}

async function portIsFree(port) {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer()
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') resolvePort(false)
      else reject(error)
    })
    server.listen(port, '127.0.0.1', () => server.close(() => resolvePort(true)))
  })
}

function listenerPids(port) {
  try {
    if (process.platform === 'win32') {
      const output = execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true })
      return [...new Set(output.split(/\r?\n/).flatMap((line) => {
        const match = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+:\d+\s+LISTENING\s+(\d+)\s*$/i)
        return match && Number(match[1]) === port ? [Number(match[2])] : []
      }))]
    }
    const output = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
    return [...new Set(output.split(/\s+/).map(Number).filter(Number.isInteger))]
  } catch (error) {
    if (error.status === 1 || error.code === 'ENOENT') return []
    throw error
  }
}

async function reclaimPort(port) {
  if (await portIsFree(port)) return
  const pids = listenerPids(port).filter((pid) => pid > 0 && pid !== process.pid)
  if (!pids.length) throw new Error(`Port ${port} is busy, but its owning process could not be identified.`)
  for (const pid of pids) {
    console.log(`Stopping process ${pid} using port ${port}...`)
    if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true })
    else process.kill(pid, 'SIGTERM')
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await portIsFree(port)) return
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
  }
  throw new Error(`Could not free port ${port} after stopping its listener.`)
}

const frontendPort = 5173
const backendPort = Number(process.env.PORT ?? 8000)
try {
  await reclaimPort(frontendPort)
  await reclaimPort(backendPort)
} catch (error) {
  console.error(`Unable to prepare development ports: ${error.message}`)
  process.exit(1)
}

console.log('\nOpenBook development servers')
console.log(`Frontend URL: http://127.0.0.1:${frontendPort}/`)
console.log(`Backend API health: http://127.0.0.1:${backendPort}/api/health\n`)

let stopping = false
const children = []

function stopAll() {
  if (stopping) return
  stopping = true
  for (const child of children) {
    if (!child.pid || child.exitCode !== null) continue
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      killer.unref()
    } else {
      child.kill('SIGTERM')
    }
  }
}

function start(name, cli, args, cwd, env = process.env) {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: 'inherit', windowsHide: true })
  children.push(child)
  child.on('error', (error) => {
    console.error(`${name} failed to start: ${error.message}`)
    stopAll()
  })
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`${name} stopped${signal ? ` (${signal})` : ` (exit ${code})`}. Stopping the other development server.`)
      stopAll()
    }
  })
}

process.on('SIGINT', stopAll)
process.on('SIGTERM', stopAll)
start('Backend API', apiCli, ['watch', 'src/server.ts'], backendDir, {
  ...process.env,
  FRONTEND_ORIGIN: `http://127.0.0.1:${frontendPort}`,
})
start('Frontend', viteCli, ['--host', '127.0.0.1', '--port', String(frontendPort), '--strictPort'], frontendDir)
