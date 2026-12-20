'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { download } = require('./download.cjs');
const { extractZip, safeDestination } = require('./archive.cjs');

async function atomicJSON(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file + '.tmp', JSON.stringify(value, null, 2));
  await fsp.rename(file + '.tmp', file);
}
async function readJSON(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return fallback; throw error; }
}
async function hashFile(file, signal) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) { signal?.throwIfAborted(); hash.update(chunk); }
  return hash.digest('hex');
}
class Installer {
  constructor(root, pack, onProgress = () => {}, dependencies = {}) {
    this.root = path.resolve(root);
    this.pack = pack;
    this.onProgress = onProgress;
    this.download = dependencies.download || download;
    this.extract = dependencies.extract || extractZip;
    this.id = 'astral-' + crypto.createHash('sha256').update(require('./pack-base.cjs').identity(pack)).digest('hex').slice(0, 12);
    this.instance = path.join(this.root, 'instances', this.id);
    this.gameDirectory = path.join(this.instance, 'minecraft');
    this.runtime = path.join(this.root, 'runtime', pack.java.version);
    this.javaPath = path.join(this.runtime, pack.java.folder, 'bin', 'java.exe');
    // The Forge installer is part of the runtime: clearing the download cache must not uninstall the pack.
    this.forgeCache = path.join(this.root, 'downloads', `forge-${pack.minecraft}-${pack.forge}.jar`);
    this.forgePath = path.join(this.root, 'runtime', 'forge', `forge-${pack.minecraft}-${pack.forge}.jar`);
    this.portable = require('./portable-pack.cjs').isPortable(pack);
    if(this.portable){this.javaPath=path.join(this.gameDirectory,'runtime','bin','java.exe');this.forgePath=path.join(this.gameDirectory,'client.jar');}
  }
  // Earlier versions launched Forge straight from downloads/. That file was verified when it was downloaded.
  migrateForge() {
    if (this.portable || fs.existsSync(this.forgePath) || !this.forgeCache || !fs.existsSync(this.forgeCache)) return;
    try {
      fs.mkdirSync(path.dirname(this.forgePath), { recursive: true });
      const temp = this.forgePath + '.' + process.pid + '.tmp';
      try { fs.copyFileSync(this.forgeCache, temp); fs.renameSync(temp, this.forgePath); } finally { fs.rmSync(temp, { force: true }); }
    } catch {}
  }
  async catalogListed() {
    if (require('./pack-base.cjs').isOriginal(this.pack)) return true;
    const files = await readJSON(path.join(this.instance, '.catalog-files.json'));
    return Array.isArray(files) && files.length > 0;
  }
  async installed() {
    this.migrateForge();
    const record = await readJSON(path.join(this.instance, '.astral-install.json'));
    return !!(record && record.driveFileId === this.pack.driveFileId &&
      fs.existsSync(path.join(this.gameDirectory, 'mods')) && fs.existsSync(this.javaPath) && fs.existsSync(this.forgePath) && await this.catalogListed());
  }
  report(phase, message, extra = {}) { this.onProgress({ phase, message, ...extra }); }
  async cachedDownload(name, options, signal) {
    const cache = path.join(this.root, 'downloads');
    const target = path.join(cache, name);
    const record = await readJSON(target + '.json');
    if (record && fs.existsSync(target)) {
      this.report('verify', 'Проверяем ранее скачанный архив…');
      const stat = await fsp.stat(target);
      if ((!options.expectedBytes || stat.size === options.expectedBytes) && await hashFile(target, signal) === (options.sha256 || record.sha256)) return target;
      await fsp.rm(target, { force: true });
    }
    // A prior interrupted write cannot be mistaken for a complete archive.
    if (fs.existsSync(target)) await fsp.rm(target, { force: true });
    const recordNew = await this.download({ ...options, destination: target, signal, onProgress: progress => this.report('download', options.driveFileId ? 'Скачиваем сборку с Google Drive' : 'Подготавливаем Java и Forge', progress) });
    await atomicJSON(target + '.json', recordNew);
    return target;
  }
  async ensureJava(stage, signal) {
    if (this.portable || fs.existsSync(this.javaPath)) return;
    const javaZip = await this.cachedDownload('java-' + this.pack.java.version + '.zip', this.pack.java, signal);
    this.report('extract', `Устанавливаем Java ${this.pack.java.major || 17}…`);
    const javaStage = path.join(stage, 'java');
    await this.extract(javaZip, javaStage, { signal });
    if (!fs.existsSync(path.join(javaStage, this.pack.java.folder, 'bin', 'java.exe'))) throw new Error('В архиве Java отсутствует приложение.');
    await fsp.mkdir(path.dirname(this.runtime), { recursive: true });
    signal.throwIfAborted();
    // runtime/<java version> belongs to the launcher and holds only this JRE; a folder without java.exe is an interrupted install.
    if (fs.existsSync(this.runtime)) await fsp.rename(this.runtime, path.join(stage, 'broken-java'));
    await fsp.rename(javaStage, this.runtime);
  }
  async ensureForge(signal) {
    if (this.portable || fs.existsSync(this.forgePath)) return;
    const cached = await this.cachedDownload(`forge-${this.pack.minecraft}-${this.pack.forge}.jar`, this.pack.forgeInstaller, signal);
    await fsp.mkdir(path.dirname(this.forgePath), { recursive: true });
    const temp = this.forgePath + '.tmp';
    await fsp.copyFile(cached, temp); await fsp.rename(temp, this.forgePath);
  }
  async unpackArchive(stage, signal) {
    const zip = await this.cachedDownload('astral-' + this.pack.driveFileId + '.zip', {
      driveFileId: this.pack.driveFileId, expectedBytes: this.pack.archiveBytes, sha256: this.pack.sha256
    }, signal);
    const gameStage = path.join(stage, 'instance', 'minecraft');
    this.report('extract', 'Устанавливаем моды и ресурсы…');
    await this.extract(zip, gameStage, { signal, prefix: this.pack.archivePrefix || '', onProgress: ({ count, total }) => this.report('extract', 'Устанавливаем моды и ресурсы…', { count, totalFiles: total }) });
    const mods = (await fsp.readdir(path.join(gameStage, 'mods')).catch(() => [])).filter(name => name.endsWith('.jar'));
    if (!mods.length) throw new Error('В архиве нет папки mods с модами. Установка остановлена.');
    if(this.portable){const p=await require('./portable-pack.cjs').inspectPortable(gameStage,this.pack);if(!p||p.java.sha256!==this.pack.java.sha256||p.forgeInstaller.sha256!==this.pack.forgeInstaller.sha256)throw Error('Комплектные Java и клиент не соответствуют проверенному архиву.');}
    const catalogFiles = require('./pack-base.cjs').isOriginal(this.pack) ? null : await require('./catalog-analyze.cjs').inventory(gameStage);
    return { gameStage, mods, catalogFiles };
  }
  async writeRecord(instance, mods, catalogFiles) {
    await atomicJSON(path.join(instance, '.astral-install.json'), { driveFileId: this.pack.driveFileId, version: this.pack.version, installedAt: new Date().toISOString(), mods: mods.length });
    if (catalogFiles) await atomicJSON(path.join(instance, '.catalog-files.json'), catalogFiles);
  }
  // Repairs a damaged installation in place. Worlds are never touched; pack binaries are replaced and
  // other files (configs, options) are only added when missing, so player settings survive.
  async mergeInstance(gameStage, signal) {
    const replace = /^(mods|resourcepacks|shaderpacks)\//i;
    const walk = async relative => {
      for (const entry of await fsp.readdir(path.join(gameStage, relative), { withFileTypes: true })) {
        signal.throwIfAborted();
        const name = relative ? relative + '/' + entry.name : entry.name;
        if (/^saves(\/|$)/i.test(name)) continue;
        if (entry.isDirectory()) { await walk(name); continue; }
        if (!entry.isFile()) continue;
        const target = safeDestination(this.gameDirectory, name);
        let cursor = this.gameDirectory;
        for (const part of name.split('/')) {
          cursor = path.join(cursor, part);
          const stat = await fsp.lstat(cursor).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
          if (stat?.isSymbolicLink()) throw new Error('В папке сборки обнаружена ссылка. Восстановление остановлено.');
          if (stat && cursor === target && !stat.isFile()) throw new Error('Вместо файла обнаружена папка: ' + name);
        }
        const exists = fs.existsSync(target);
        if (exists && !replace.test(name)) continue;
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.rename(path.join(gameStage, ...name.split('/')), target);
      }
    };
    await walk('');
  }
  async install(ramMB, signal) {
    if (await this.installed()) return;
    await fsp.mkdir(this.root, { recursive: true });
    const space = await fsp.statfs(this.root);
    // Repairing in place needs the archive and its unpacked copy, not a second full instance.
    const repairing = fs.existsSync(this.instance), need = repairing ? this.pack.archiveBytes * 2 + 1024 ** 3 : this.pack.archiveBytes * 3 + 2 * 1024 ** 3;
    if (Number(space.bavail) * Number(space.bsize) < need) throw new Error(`Недостаточно места: освободите хотя бы ${Math.ceil(need / 1024 ** 3)} ГБ для ${repairing ? 'восстановления' : 'установки'}.`);
    const stagingRoot = path.join(this.root, '.staging');
    await fsp.mkdir(stagingRoot, { recursive: true });
    const stage = await fsp.mkdtemp(path.join(stagingRoot, 'install-'));
    try {
      await this.ensureJava(stage, signal);
      await this.ensureForge(signal);
      if (fs.existsSync(this.instance)) {
        const record = await readJSON(path.join(this.instance, '.astral-install.json'));
        const mods = (await fsp.readdir(path.join(this.gameDirectory, 'mods')).catch(() => [])).filter(name => name.endsWith('.jar'));
        if (record && mods.length && await this.catalogListed()) {
          // Only Java/Forge or the download link changed: the files themselves are checked by the repair that follows.
          await this.writeRecord(this.instance, mods, null);
        } else {
          this.report('extract', 'Восстанавливаем сборку. Миры и настройки сохраняются…');
          const unpacked = await this.unpackArchive(stage, signal);
          signal.throwIfAborted();
          await this.mergeInstance(unpacked.gameStage, signal);
          await this.writeRecord(this.instance, unpacked.mods, unpacked.catalogFiles);
        }
        this.report('ready', 'Сборка восстановлена. Миры сохранены.');
        return;
      }
      const { gameStage, mods, catalogFiles } = await this.unpackArchive(stage, signal);
      const instanceStage = path.dirname(gameStage);
      await this.writeRecord(instanceStage, mods, catalogFiles);
      await fsp.mkdir(path.dirname(this.instance), { recursive: true });
      signal.throwIfAborted();
      await fsp.rename(instanceStage, this.instance);
      this.report('ready', 'Сборка установлена. Можно играть.');
    } finally {
      // The directory is created by mkdtemp and checked before recursive removal.
      if (path.resolve(stage).startsWith(path.resolve(stagingRoot) + path.sep)) await fsp.rm(stage, { recursive: true, force: true });
    }
  }
  async setMemory(ramMB) {
    if (!Number.isInteger(ramMB) || ramMB < 4096 || ramMB > 32768) throw new Error('Выберите от 4 до 32 ГБ памяти.');
  }
}
module.exports = { Installer, readJSON, atomicJSON, hashFile };
