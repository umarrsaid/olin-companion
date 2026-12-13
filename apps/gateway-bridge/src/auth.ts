import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYSTEM_ALLOWED_USERS_PATH = '/opt/data/confidential/allowed_users.json';
const MAGIC_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_TTL_MINUTES = 1440;
const DEFAULT_SUPER_USER = '6281223118683';

export interface MagicCodeRecord {
  code: string;
  phone: string;
  name?: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'consumed' | 'revoked';
  consumedAt?: string;
}

export interface AuthUser {
  phone: string;
  name?: string;
  role: 'superuser' | 'user';
  hermesSessionKey: string;
}

export interface AuthSession extends AuthUser {
  token: string;
  deviceId?: string;
  createdAt: string;
}

export interface AllowedUserStatus {
  phone: string;
  name?: string;
  isSuperuser: boolean;
  hasPendingMagicCode: boolean;
}

export interface GenerateMagicCodeInput {
  phone: string;
  name?: string;
  ttlMinutes?: number;
  createdBy: string;
  isAdminAuthorized?: boolean;
}

export interface GenerateMagicCodeResult extends MagicCodeRecord {
  hermesSessionKey: string;
}

export interface RedeemMagicCodeResult {
  sessionToken: string;
  user: AuthUser;
  session: AuthSession;
}

export type RedeemResult = RedeemMagicCodeResult;

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; maxBuffer?: number },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown;

interface RemoteRedeemResponse {
  ok?: boolean;
  phone?: string;
  name?: string | null;
  role?: string;
  hermesSessionKey?: string;
  error?: string;
}

export interface AuthManagerOptions {
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  remoteSshHost?: string;
  localMagicScriptPath?: string;
  execFileFn?: ExecFileFn;
}

interface AllowedUsersFileSchema {
  super_user?: string;
  allowed_users?: string[];
  call_authorized_users?: Record<string, string>;
  amprok_users?: Record<string, string | { name?: string; role?: string }>;
}

interface ResolvedAllowedConfig {
  superUser: string;
  allowedUsers: Set<string>;
  names: Map<string, string>;
}

export class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/**
 * Normalize Indonesian WhatsApp phone numbers into canonical `628...` digit form.
 */
export function normalizeWaPhone(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withoutJid = trimmed.replace(/@(s\.whatsapp\.net|c\.us)$/i, '');
  const cleaned = withoutJid.replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(cleaned)) return '';
  if (cleaned.startsWith('0')) {
    return `62${cleaned.slice(1)}`;
  }
  if (cleaned.startsWith('8')) {
    return `62${cleaned}`;
  }
  return cleaned;
}

function isValidWaPhone(normalized: string): boolean {
  return /^\d{8,16}$/.test(normalized);
}

export function buildHermesWaSessionKey(phone: string): string {
  return `agent:main:whatsapp:dm:${phone}`;
}

export class AuthManager {
  public readonly dataDir: string;
  public readonly remoteSshHost?: string;
  public readonly localMagicScriptPath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly magicCodesFile: string;
  private readonly sessionsFile: string;
  private readonly execFileFn: ExecFileFn;

  constructor(options: AuthManagerOptions = {}) {
    this.dataDir = options.dataDir
      ? path.resolve(options.dataDir)
      : path.resolve(__dirname, '../data');
    this.env = options.env ?? process.env;
    const rawSshHost =
      options.remoteSshHost !== undefined
        ? options.remoteSshHost
        : this.env.MAGIC_STORE_SSH;
    const trimmedSshHost = rawSshHost?.trim();
    this.remoteSshHost =
      trimmedSshHost && !trimmedSshHost.startsWith('-') ? trimmedSshHost : undefined;
    const rawLocalScript =
      options.localMagicScriptPath !== undefined
        ? options.localMagicScriptPath
        : this.env.LOCAL_MAGIC_SCRIPT;
    const trimmedLocalScript = rawLocalScript?.trim();
    this.localMagicScriptPath = trimmedLocalScript || undefined;
    this.execFileFn = options.execFileFn ?? execFile;
    this.magicCodesFile = path.join(this.dataDir, 'magic_codes.json');
    this.sessionsFile = path.join(this.dataDir, 'sessions.json');
  }

  private loadAllowedConfig(): ResolvedAllowedConfig {
    const localPath = path.join(this.dataDir, 'allowed_users.json');
    const sourcePath = fs.existsSync(localPath)
      ? localPath
      : fs.existsSync(SYSTEM_ALLOWED_USERS_PATH)
        ? SYSTEM_ALLOWED_USERS_PATH
        : null;

    if (sourcePath) {
      const raw = fs.readFileSync(sourcePath, 'utf8');
      const parsed = JSON.parse(raw) as AllowedUsersFileSchema;
      const superUser =
        normalizeWaPhone(parsed.super_user || '') ||
        normalizeWaPhone(this.env.HERMES_SUPER_USER || DEFAULT_SUPER_USER) ||
        DEFAULT_SUPER_USER;

      const allowedUsers = new Set<string>();
      allowedUsers.add(superUser);
      for (const entry of parsed.allowed_users || []) {
        const normalized = normalizeWaPhone(entry);
        if (isValidWaPhone(normalized)) {
          allowedUsers.add(normalized);
        }
      }

      const names = new Map<string, string>();
      if (parsed.call_authorized_users) {
        for (const [phone, label] of Object.entries(parsed.call_authorized_users)) {
          const normalized = normalizeWaPhone(phone);
          if (normalized && typeof label === 'string' && label.trim()) {
            names.set(normalized, label.trim());
          }
        }
      }
      if (parsed.amprok_users) {
        for (const [phone, info] of Object.entries(parsed.amprok_users)) {
          const normalized = normalizeWaPhone(phone);
          if (!normalized || names.has(normalized)) continue;
          const resolvedName =
            typeof info === 'string' ? info.trim() : info?.name?.trim();
          if (resolvedName) {
            names.set(normalized, resolvedName);
          }
        }
      }

      return { superUser, allowedUsers, names };
    }

    const superUser =
      normalizeWaPhone(this.env.HERMES_SUPER_USER || DEFAULT_SUPER_USER) ||
      DEFAULT_SUPER_USER;
    const allowedUsers = new Set<string>([superUser]);
    const envUsers = (this.env.HERMES_ALLOWED_USERS || '')
      .split(/[,;\s]+/)
      .map((item) => normalizeWaPhone(item))
      .filter((phone) => isValidWaPhone(phone));
    for (const phone of envUsers) {
      allowedUsers.add(phone);
    }

    return { superUser, allowedUsers, names: new Map() };
  }

  private readJsonArray<T>(filePath: string): T[] {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }

  private writeJsonArray<T>(filePath: string, items: T[]): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(items, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  private generateUniqueCode(existingCodes: Set<string>): string {
    for (let attempt = 0; attempt < 32; attempt++) {
      let suffix = '';
      for (let i = 0; i < 6; i++) {
        suffix += MAGIC_CODE_ALPHABET[crypto.randomInt(0, MAGIC_CODE_ALPHABET.length)];
      }
      const candidate = `OLIN-${suffix}`;
      if (!existingCodes.has(candidate)) {
        return candidate;
      }
    }
    throw new AuthError(500, 'Gagal menghasilkan Magic Code unik.');
  }

  public generateMagicCode(input: GenerateMagicCodeInput): GenerateMagicCodeResult {
    const config = this.loadAllowedConfig();
    const normalizedActor = normalizeWaPhone(input.createdBy);
    const isSuperuser =
      input.isAdminAuthorized === true ||
      (Boolean(normalizedActor) && normalizedActor === config.superUser);

    if (!isSuperuser) {
      throw new AuthError(
        403,
        'Akses ditolak: hanya Superuser yang berhak membuat Magic Code.',
      );
    }

    const targetPhone = normalizeWaPhone(input.phone);
    if (!isValidWaPhone(targetPhone)) {
      throw new AuthError(400, 'Format nomor WhatsApp tidak valid.');
    }

    if (targetPhone !== config.superUser && !config.allowedUsers.has(targetPhone)) {
      throw new AuthError(
        403,
        `Nomor ${targetPhone} belum terdaftar di daftar allowed_users.json.`,
      );
    }

    const ttlMinutes =
      input.ttlMinutes === undefined ? DEFAULT_TTL_MINUTES : Number(input.ttlMinutes);
    if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0) {
      throw new AuthError(400, 'Durasi berlaku (ttlMinutes) harus lebih dari 0.');
    }

    const codes = this.readJsonArray<MagicCodeRecord>(this.magicCodesFile);
    const existingSet = new Set(codes.map((c) => c.code.toUpperCase()));
    const code = this.generateUniqueCode(existingSet);

    const nowMs = Date.now();
    const resolvedName = input.name?.trim() || config.names.get(targetPhone) || undefined;
    const record: MagicCodeRecord = {
      code,
      phone: targetPhone,
      ...(resolvedName ? { name: resolvedName } : {}),
      createdBy: normalizedActor || input.createdBy || config.superUser,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMinutes * 60_000).toISOString(),
      status: 'pending',
    };

    codes.push(record);
    this.writeJsonArray(this.magicCodesFile, codes);

    return {
      ...record,
      hermesSessionKey: buildHermesWaSessionKey(targetPhone),
    };
  }

  private createAndPersistSession(params: {
    phone: string;
    name?: string;
    role: 'superuser' | 'user';
    hermesSessionKey: string;
    deviceId?: string;
  }): RedeemMagicCodeResult {
    const token = `olin_${crypto.randomBytes(24).toString('hex')}`;
    const session: AuthSession = {
      token,
      phone: params.phone,
      ...(params.name ? { name: params.name } : {}),
      role: params.role,
      hermesSessionKey: params.hermesSessionKey,
      ...(params.deviceId?.trim() ? { deviceId: params.deviceId.trim() } : {}),
      createdAt: new Date().toISOString(),
    };

    const sessions = this.readJsonArray<AuthSession>(this.sessionsFile);
    sessions.push(session);
    this.writeJsonArray(this.sessionsFile, sessions);

    const user: AuthUser = {
      phone: session.phone,
      ...(session.name ? { name: session.name } : {}),
      role: session.role,
      hermesSessionKey: session.hermesSessionKey,
    };

    return { sessionToken: token, user, session };
  }

  private execRedeemCommand(cmd: string, args: string[]): Promise<RemoteRedeemResponse> {
    return new Promise((resolve, reject) => {
      this.execFileFn(
        cmd,
        args,
        { timeout: 12_000, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          const rawOut = String(stdout || '').trim();
          if (rawOut) {
            try {
              const parsed = JSON.parse(rawOut) as RemoteRedeemResponse;
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                resolve(parsed);
                return;
              }
            } catch {
              // Fall through to transport/parse error handling below.
            }
          }

          if (err) {
            reject(
              new AuthError(502, 'Gagal memverifikasi Magic Code ke server pusat.'),
            );
            return;
          }

          reject(
            new AuthError(
              502,
              'Respon verifikasi Magic Code dari server pusat tidak valid.',
            ),
          );
        },
      );
    });
  }

  private execLocalRedeem(normalizedCode: string): Promise<RemoteRedeemResponse> {
    const scriptPath = this.localMagicScriptPath;
    if (!scriptPath) {
      return Promise.reject(
        new AuthError(401, 'Kode magic tidak ditemukan atau tidak valid.'),
      );
    }
    return this.execRedeemCommand('python3', [scriptPath, 'redeem', normalizedCode]);
  }

  private execRemoteRedeem(normalizedCode: string): Promise<RemoteRedeemResponse> {
    const host = this.remoteSshHost;
    if (!host) {
      return Promise.reject(
        new AuthError(401, 'Kode magic tidak ditemukan atau tidak valid.'),
      );
    }
    return this.execRedeemCommand('ssh', [
      '-o',
      'ConnectTimeout=8',
      '-o',
      'BatchMode=yes',
      host,
      'python3',
      '/opt/data/oline_companion_auth/magic_code.py',
      'redeem',
      normalizedCode,
    ]);
  }

  public async redeemMagicCode(
    rawCode: string,
    deviceId?: string,
  ): Promise<RedeemMagicCodeResult> {
    const normalized = String(rawCode || '').trim().toUpperCase();
    if (!normalized) {
      throw new AuthError(400, 'Kode magic wajib diisi.');
    }

    const codes = this.readJsonArray<MagicCodeRecord>(this.magicCodesFile);
    const record = codes.find((item) => item.code.toUpperCase() === normalized);

    if (record) {
      if (record.status === 'consumed') {
        throw new AuthError(401, 'Kode magic sudah pernah digunakan dan hangus.');
      }
      if (record.status === 'revoked') {
        throw new AuthError(401, 'Kode magic sudah dicabut.');
      }
      if (record.status !== 'pending') {
        throw new AuthError(401, 'Kode magic tidak aktif.');
      }

      const expiresAtMs = new Date(record.expiresAt).getTime();
      if (!Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) {
        throw new AuthError(401, 'Kode magic sudah kedaluwarsa.');
      }

      const config = this.loadAllowedConfig();
      if (record.phone !== config.superUser && !config.allowedUsers.has(record.phone)) {
        throw new AuthError(
          403,
          `Nomor ${record.phone} sudah tidak terdaftar di allowed_users.json.`,
        );
      }

      // Burn immediately to enforce strict single-use semantics.
      record.status = 'consumed';
      record.consumedAt = new Date().toISOString();
      this.writeJsonArray(this.magicCodesFile, codes);

      const role: 'superuser' | 'user' =
        record.phone === config.superUser ? 'superuser' : 'user';
      const name = record.name || config.names.get(record.phone) || undefined;
      const hermesSessionKey = buildHermesWaSessionKey(record.phone);

      return this.createAndPersistSession({
        phone: record.phone,
        name,
        role,
        hermesSessionKey,
        deviceId,
      });
    }

    if (
      (!this.localMagicScriptPath && !this.remoteSshHost) ||
      !/^[A-Z0-9-]+$/.test(normalized)
    ) {
      throw new AuthError(401, 'Kode magic tidak ditemukan atau tidak valid.');
    }

    const remote = this.localMagicScriptPath
      ? await this.execLocalRedeem(normalized)
      : await this.execRemoteRedeem(normalized);
    if (!remote.ok) {
      const errorMsg =
        typeof remote.error === 'string' && remote.error.trim()
          ? remote.error.trim()
          : 'Magic code tidak valid.';
      throw new AuthError(401, errorMsg);
    }

    const phone = normalizeWaPhone(String(remote.phone || ''));
    if (!isValidWaPhone(phone)) {
      throw new AuthError(502, 'Data pengguna Magic Code dari server pusat tidak valid.');
    }

    const config = this.loadAllowedConfig();
    const role: 'superuser' | 'user' =
      remote.role === 'superuser'
        ? 'superuser'
        : remote.role === 'user'
          ? 'user'
          : phone === config.superUser
            ? 'superuser'
            : 'user';
    const name =
      (typeof remote.name === 'string' && remote.name.trim()) ||
      config.names.get(phone) ||
      undefined;
    const hermesSessionKey =
      (typeof remote.hermesSessionKey === 'string' && remote.hermesSessionKey.trim()) ||
      buildHermesWaSessionKey(phone);

    return this.createAndPersistSession({
      phone,
      name,
      role,
      hermesSessionKey,
      deviceId,
    });
  }

  public getSession(token?: string): AuthSession | null {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) return null;

    const sessions = this.readJsonArray<AuthSession>(this.sessionsFile);
    const session = sessions.find((s) => s.token === cleanToken);
    if (!session) return null;

    const config = this.loadAllowedConfig();
    if (
      !this.remoteSshHost &&
      session.phone !== config.superUser &&
      !config.allowedUsers.has(session.phone)
    ) {
      return null;
    }

    const name = session.name || config.names.get(session.phone) || undefined;
    const role = this.remoteSshHost
      ? session.role
      : session.phone === config.superUser
        ? 'superuser'
        : 'user';
    return {
      ...session,
      ...(name ? { name } : {}),
      role,
      hermesSessionKey: session.hermesSessionKey || buildHermesWaSessionKey(session.phone),
    };
  }

  public revokeSession(token?: string): boolean {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) return false;

    const sessions = this.readJsonArray<AuthSession>(this.sessionsFile);
    const remaining = sessions.filter((s) => s.token !== cleanToken);
    if (remaining.length === sessions.length) return false;

    this.writeJsonArray(this.sessionsFile, remaining);
    return true;
  }

  public listAllowedUsersWithStatus(): AllowedUserStatus[] {
    const config = this.loadAllowedConfig();
    const codes = this.readJsonArray<MagicCodeRecord>(this.magicCodesFile);
    const nowMs = Date.now();
    const pendingPhones = new Set(
      codes
        .filter((c) => {
          if (c.status !== 'pending') return false;
          const exp = new Date(c.expiresAt).getTime();
          return Number.isFinite(exp) && exp > nowMs;
        })
        .map((c) => c.phone),
    );

    return Array.from(config.allowedUsers).map((phone) => {
      const name = config.names.get(phone);
      return {
        phone,
        ...(name ? { name } : {}),
        isSuperuser: phone === config.superUser,
        hasPendingMagicCode: pendingPhones.has(phone),
      };
    });
  }
}
