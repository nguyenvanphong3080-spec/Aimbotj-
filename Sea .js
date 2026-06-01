const mem = require('memoryjs');
const robot = require('robotjs');

// ========== OFFSETS (cập nhật theo game của bạn) ==========
const OFF_VIEWMATRIX   = 0x2C4E1F0;
const OFF_ENTITYLIST   = 0x2E5A788;
const OFF_LOCALPLAYER  = 0x2E5A530;
const OFF_POSITION     = 0x18C;
const OFF_HEAD         = 0x1A8;
const OFF_HEALTH       = 0x204;
const OFF_TEAM         = 0x258;
const OFF_WEAPON       = 0x1B0;

// ========== CẤU HÌNH AIMLOCK ==========
const SCREEN_W = 1920;
const SCREEN_H = 1080;
const AIM_FOV  = 300;          // góc quét (pixel)
const HEAD_OFFSET = 0.33;      // nâng lên đầu một chút

// ⚡ SIÊU NHẠY: 99.999.999 – nghĩa là nhảy tức thì, không smooth
const SENSITIVITY = 99999999;   // không dùng trực tiếp, chỉ để thể hiện ý đồ
// Thực tế: gán SMOOTH = 0 (tắt smooth) hoặc di chuyển tức thì

let processHandle = null;
let moduleBase = 0;
let viewMatrix = new Float32Array(16);
let localTeam = -1;
let aimTargetAddr = 0;

// ========== HÀM ĐỌC BỘ NHỚ ==========
function readFloat(addr) {
    try { return mem.readMemory(processHandle, addr, 'float'); } catch(e) { return 0; }
}
function readInt(addr) {
    try { return mem.readMemory(processHandle, addr, 'int'); } catch(e) { return 0; }
}
function readUInt(addr) {
    try { return mem.readMemory(processHandle, addr, 'uint32'); } catch(e) { return 0; }
}
function readVector3(addr) {
    return {
        x: readFloat(addr),
        y: readFloat(addr + 4),
        z: readFloat(addr + 8)
    };
}
function readMatrix(addr) {
    try {
        const buf = mem.readBuffer(processHandle, addr, 64);
        for (let i = 0; i < 16; i++)
            viewMatrix[i] = buf.readFloatLE(i * 4);
    } catch(e) {}
}

// ========== WORLD → SCREEN ==========
function worldToScreen(worldPos) {
    const x = viewMatrix[0]*worldPos.x + viewMatrix[1]*worldPos.y + viewMatrix[2]*worldPos.z + viewMatrix[3];
    const y = viewMatrix[4]*worldPos.x + viewMatrix[5]*worldPos.y + viewMatrix[6]*worldPos.z + viewMatrix[7];
    const w = viewMatrix[12]*worldPos.x + viewMatrix[13]*worldPos.y + viewMatrix[14]*worldPos.z + viewMatrix[15];
    if (w < 0.001) return null;
    const invW = 1.0 / w;
    return {
        x: (SCREEN_W/2) + (x * invW * SCREEN_W/2),
        y: (SCREEN_H/2) - (y * invW * SCREEN_H/2)
    };
}

// ========== TÌM ENEMY GẦN TÂM NHẤT ==========
function getBestTarget() {
    const listAddr = readUInt(moduleBase + OFF_ENTITYLIST);
    if (!listAddr) return null;

    const mouse = robot.getMousePos();
    let bestDist = AIM_FOV;
    let bestScreen = null;
    let bestEntityAddr = 0;

    for (let i = 0; i < 64; i++) {
        const entAddr = readUInt(listAddr + i * 4);
        if (!entAddr) continue;

        const health = readFloat(entAddr + OFF_HEALTH);
        const team   = readInt(entAddr + OFF_TEAM);
        if (health <= 0 || team === localTeam) continue;

        const headPos = readVector3(entAddr + OFF_HEAD);
        headPos.z += HEAD_OFFSET;
        const screen = worldToScreen(headPos);
        if (!screen) continue;

        const dx = screen.x - mouse.x;
        const dy = screen.y - mouse.y;
        const dist = Math.hypot(dx, dy);
        if (dist < bestDist) {
            bestDist = dist;
            bestScreen = screen;
            bestEntityAddr = entAddr;
        }
    }
    return bestScreen ? { screen: bestScreen, addr: bestEntityAddr } : null;
}

// ========== AIMLOCK – DI CHUYỂN CHUỘT TỨC THÌ (SENSITIVITY = VÔ CÙNG) ==========
function aimAt(screenPos) {
    // Di chuyển chuột ngay lập tức đến vị trí đầu địch → không smooth, không delay
    robot.moveMouse(Math.round(screenPos.x), Math.round(screenPos.y));
}

// ========== MỞ PROCESS + MODULE ==========
async function getProcessIdByName(name) {
    return new Promise((resolve, reject) => {
        mem.getProcesses((err, procs) => {
            if (err) return reject(err);
            const found = procs.find(p => p.szExeFile.toLowerCase() === name.toLowerCase());
            resolve(found ? found.th32ProcessID : 0);
        });
    });
}

function openProcess(pid) {
    processHandle = mem.openProcess(pid);
    if (!processHandle) throw new Error('Cannot open process');
}

async function getModuleBase(modName) {
    return new Promise((resolve, reject) => {
        mem.getModules(processHandle.th32ProcessID, (err, mods) => {
            if (err) return reject(err);
            const mod = mods.find(m => m.szModule.toLowerCase() === modName.toLowerCase());
            resolve(mod ? mod.modBaseAddr : 0);
        });
    });
}

// ========== MAIN LOOP ==========
async function main() {
    // Tìm process (Free Fire thường dùng freefiremax.exe hoặc FreeFire.exe)
    let pid = await getProcessIdByName('freefiremax.exe');
    if (!pid) pid = await getProcessIdByName('FreeFire.exe');
    if (!pid) {
        console.error('❌ Không tìm thấy game. Hãy chạy game trước.');
        process.exit(1);
    }
    console.log(`✅ Tìm thấy PID: ${pid}`);

    openProcess(pid);
    // Module chính: anogsclient.dll (Free Fire) hoặc libil2cpp.so (Android emu)
    moduleBase = await getModuleBase('anogsclient.dll');
    if (!moduleBase) moduleBase = await getModuleBase('libil2cpp.so');
    if (!moduleBase) {
        console.error('❌ Không tìm thấy module game.');
        process.exit(1);
    }
    console.log(`✅ Module base: 0x${moduleBase.toString(16)}`);

    console.log('🔥 AIMLOCK SIÊU NHẠY (SENSITIVITY = 99.999.999) ĐÃ BẬT');
    console.log('→ Chuột sẽ nhảy tức thì vào đầu địch trong FOV 300px');

    while (true) {
        // 1. Cập nhật ma trận view
        readMatrix(moduleBase + OFF_VIEWMATRIX);

        // 2. Lấy team của local player
        const localAddr = readUInt(moduleBase + OFF_LOCALPLAYER);
        if (localAddr) localTeam = readInt(localAddr + OFF_TEAM);

        // 3. Tìm mục tiêu tốt nhất
        const target = getBestTarget();
        if (target) {
            aimAt(target.screen);   // 🔥 DI CHUYỂN TỨC THÌ – độ nhạy vô cực
            aimTargetAddr = target.addr;
        }

        // Sleep 1ms để không nghẽn CPU (vẫn đủ nhanh để bám dính)
        await new Promise(resolve => setTimeout(resolve, 1));
    }
}

main().catch(console.error);