/**
 * 路径比较用的规范形式：统一正斜杠、去掉末尾斜杠。
 * 本机和 Windows 远端不区分大小写，转成小写；Linux 远端（ssh://<主机>/ 后面不是盘符）区分大小写，保留原样。
 * 判断规则与 remote.ts 的 remoteNativePath、后端的 native_path 一致。
 */
export function comparablePath(path: string): string {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const linuxRemote = /^ssh:\/\/[^/]+\/(?![a-zA-Z]:(\/|$))/.test(p);
  return linuxRemote ? p : p.toLowerCase();
}
