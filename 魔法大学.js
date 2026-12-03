/**
 * 魔法大学门口刷魔石 - CGAssistantJS 主插件
 * Version: 0.4.0
 *
 * 流程：
 * 莎莲娜挂机
 * -> 背包空位少于1格（即0格）
 * -> 停止遇敌
 * -> 进入魔法大学内部
 * -> HP低于1000时找护士治疗
 * -> 进入技术室出售魔石
 * -> 返回魔法大学内部及魔法大学
 * -> 回莎莲娜挂机点
 *
 * 安全规则：
 * 1. 只出售名称严格等于“魔石”的物品。
 * 2. 不调用 getSellStoneItem()。
 * 3. 背包空位少于1格时回去出售（即空位为0格）。
 * 4. 只在野外刷怪阶段启用移动中断检查。
 * 5. HP低于1000才治疗；治疗后必须确认HP回满，否则停止。
 */

var cga = global.cga;

var CONFIG = {
    farmMap: '莎莲娜',
    universityMap: '魔法大学',
    universityInsideMap: '魔法大学内部',
    techRoomMap: '技术室',

    // 莎莲娜挂机点
    farmX: 118,
    farmY: 108,

    // 莎莲娜进入魔法大学
    farmUniversityEntryX: 118,
    farmUniversityEntryY: 100,

    // 魔法大学进入内部
    universityInsideEntryX: 74,
    universityInsideEntryY: 93,

    // 魔法大学内部护士
    nurseStandX: 35,
    nurseStandY: 48,
    nurseNpcX: 35,
    nurseNpcY: 46,

    // 魔法大学内部进入技术室
    techRoomDoorX: 50,
    techRoomDoorY: 43,

    // 技术室卖魔石NPC
    sellerStandX: 19,
    sellerStandY: 11,
    sellerNpcX: 20,
    sellerNpcY: 11,

    // 技术室出口回魔法大学内部
    techRoomExitX: 7,
    techRoomExitY: 18,

    // 魔法大学内部出口回魔法大学
    universityInsideExitX: 40,
    universityInsideExitY: 59,

    // 魔法大学出口回莎莲娜
    universityFarmExitX: 75,
    universityFarmExitY: 172,

    // 少于1格空位回去出售（即0格）
    emptySlotsToReturn: 12,

    // ForceMove方向
    forceMoveDir: 0,

    // 护士治疗等待时间
    healTimeout: 20000
};

var stopped = false;

// 仅用于野外挂机阶段的移动中断
var interruptFarm = false;
var monitoringFarmMove = false;
var farmMoveRunning = false;

var activeMonitor = null;
var registeredThink = false;


/* =========================
   基础函数
========================= */

function log(msg) {
    console.log('[魔法大学刷魔石] ' + msg);
}

function fail(msg, err) {
    if (stopped) return;

    stopped = true;
    interruptFarm = true;
    monitoringFarmMove = false;

    if (activeMonitor) {
        clearInterval(activeMonitor);
        activeMonitor = null;
    }

    console.log(
        '[魔法大学刷魔石] 安全停止：' + msg,
        err || ''
    );

    log('安全停止：' + msg);
}

function currentMap() {
    return cga.GetMapName();
}

function currentXY() {
    return cga.GetMapXY();
}

function walk(list, cb) {
    if (stopped) return;

    try {
        cga.walkList(list, function(err, reason) {
            if (stopped) return;

            if (err) {
                fail(
                    '寻路失败：' + (err.message || err),
                    reason
                );
                return;
            }

            if (cb) cb();
        });
    } catch (e) {
        fail('walkList执行异常：' + e.message, e);
    }
}

function waitFarmStopped(cb, timeoutMs) {
    var start = Date.now();

    var timer = setInterval(function() {
        if (stopped) {
            clearInterval(timer);
            return;
        }

        if (!farmMoveRunning && cga.isInNormalState()) {
            clearInterval(timer);
            cb();
            return;
        }

        if (Date.now() - start > (timeoutMs || 120000)) {
            clearInterval(timer);
            fail('等待遇敌停止或人物恢复正常状态超时');
        }
    }, 500);
}


/* =========================
   背包魔石筛选
========================= */

function getStoneSellArray() {
    return cga.getInventoryItems()
        .filter(function(item) {
            return item.name === '魔石';
        })
        .map(function(item) {
            return {
                itempos: item.pos,
                itemid: item.itemid,
                count: item.count < 1 ? 1 : item.count
            };
        });
}


/* =========================
   野外挂机
========================= */

function startFarm() {
    if (stopped) return;

    if (farmMoveRunning) {
        fail('上一次遇敌循环尚未停止，拒绝重复启动');
        return;
    }

    if (currentMap() !== CONFIG.farmMap) {
        fail('准备挂机时地图不是莎莲娜，当前地图：' + currentMap());
        return;
    }

    var p = currentXY();

    if (p.x !== CONFIG.farmX || p.y !== CONFIG.farmY) {
        log('前往挂机点');
        walk([[CONFIG.farmX, CONFIG.farmY]], function() {
            startFarm();
        });
        return;
    }

    var empty = cga.getInventoryEmptySlotCount();

    if (empty < CONFIG.emptySlotsToReturn) {
        log('背包空位不足（' + empty + '格），准备回村');
        returnToVillage();
        return;
    }

    interruptFarm = false;
    monitoringFarmMove = true;

    // 注册一次即可。
    // 只有野外挂机阶段才允许此回调中断移动。
    if (!registeredThink) {
        cga.registerMoveThink(function(reason) {
            var isFarmMove = reason === 'freqMove' ||
                reason === 'freqMoveMapChanged';

            if (stopped) {
                if (isFarmMove) farmMoveRunning = false;
                return false;
            }

            // 非刷怪阶段不干扰walkList
            if (!isFarmMove || !monitoringFarmMove) return true;

            if (interruptFarm ||
                currentMap() !== CONFIG.farmMap ||
                cga.getInventoryEmptySlotCount() <
                CONFIG.emptySlotsToReturn) {

                interruptFarm = true;
                // 只有freqMove实际收到中断时，才确认旧循环已停止。
                farmMoveRunning = false;
                return false;
            }

            return true;
        });

        registeredThink = true;
    }

    log(
        '开始ForceMove刷怪，方向=' +
        CONFIG.forceMoveDir +
        '，背包空位=' +
        empty
    );

    // 开始原地高速移动
    farmMoveRunning = true;
    cga.freqMove(CONFIG.forceMoveDir);

    if (activeMonitor) {
        clearInterval(activeMonitor);
    }

    activeMonitor = setInterval(function() {
        if (stopped) {
            clearInterval(activeMonitor);
            activeMonitor = null;
            return;
        }

        if (currentMap() !== CONFIG.farmMap) {
            clearInterval(activeMonitor);
            activeMonitor = null;
            monitoringFarmMove = false;
            fail('挂机过程中地图发生变化');
            return;
        }

        if (
            interruptFarm ||
            cga.getInventoryEmptySlotCount() <
                CONFIG.emptySlotsToReturn
        ) {
            clearInterval(activeMonitor);
            activeMonitor = null;

            returnToVillage();
        }
    }, 300);
}


/* =========================
   返回魔法大学区域
========================= */

function returnToVillage() {
    if (stopped) return;

    interruptFarm = true;

    waitFarmStopped(function() {
        monitoringFarmMove = false;
        log('已停止遇敌，准备进入魔法大学内部');

        function checkHPAndContinue() {
            var player = cga.GetPlayerInfo();

            if (!player) {
                fail('无法读取人物血量，停止回补流程');
                return;
            }

            if (player.hp < 1000) {
                log('当前 HP ' + player.hp + '/' + player.maxhp +
                    '，低于1000，前往魔法大学护士治疗');
                healAtHospital();
            } else {
                log('当前 HP ' + player.hp + '/' + player.maxhp +
                    '，达到或超过1000，跳过治疗，直接卖魔石');
                sellStones();
            }
        }

        function enterUniversityInside() {
            if (currentMap() !== CONFIG.universityMap) {
                fail('进入魔法大学内部前地图不正确：' + currentMap());
                return;
            }

            walk([[
                CONFIG.universityInsideEntryX,
                CONFIG.universityInsideEntryY,
                CONFIG.universityInsideMap
            ]], function() {
                checkHPAndContinue();
            });
        }

        var map = currentMap();

        if (map === CONFIG.farmMap) {
            log('从莎莲娜进入魔法大学');
            walk([[
                CONFIG.farmUniversityEntryX,
                CONFIG.farmUniversityEntryY,
                CONFIG.universityMap
            ]], function() {
                enterUniversityInside();
            });
            return;
        }

        if (map === CONFIG.universityMap) {
            enterUniversityInside();
            return;
        }

        if (map === CONFIG.universityInsideMap) {
            checkHPAndContinue();
            return;
        }

        fail('回补时遇到未支持地图：' + map);
    }, 180000);
}


/* =========================
   医院治疗
========================= */

function healAtHospital() {
    if (stopped) return;

    if (currentMap() !== CONFIG.universityInsideMap) {
        fail('前往护士前地图不是魔法大学内部：' + currentMap());
        return;
    }

    walk([[CONFIG.nurseStandX, CONFIG.nurseStandY]], function() {
        cga.AsyncWaitNPCDialog(function(err1, dlg1) {
            if (stopped) return;

            if (err1 || !dlg1) {
                fail('没有收到护士第一次对话框', err1);
                return;
            }

            // 先注册后续对话监听
            cga.AsyncWaitNPCDialog(function(err2, dlg2) {
                if (stopped) return;

                if (err2 || !dlg2) {
                    fail('没有收到护士后续对话框', err2);
                    return;
                }

                var confirmOption;
                if (dlg2.options === 12 || dlg2.options === 4) {
                    confirmOption = 4;
                } else if (dlg2.options === 3 || dlg2.options === 1) {
                    confirmOption = 1;
                } else {
                    fail('护士后续对话没有支持的是/确定按钮：' +
                        JSON.stringify(dlg2));
                    return;
                }

                if (cga.ClickNPCDialog(confirmOption, -1) === false) {
                    fail('点击护士治疗确认按钮失败');
                    return;
                }

                waitForFullHP();
            }, CONFIG.healTimeout);

            // 注册监听后，再点击第二项
            if (cga.ClickNPCDialog(0, 2) === false) {
                fail('选择护士回复生命力菜单失败');
            }
        }, CONFIG.healTimeout);

        cga.TurnTo(CONFIG.nurseNpcX, CONFIG.nurseNpcY);
    });
}


/* =========================
   等待护士治疗完成
========================= */

function waitForFullHP() {
    if (stopped) return;

    var start = Date.now();

    var timer = setInterval(function() {
        if (stopped) {
            clearInterval(timer);
            return;
        }

        var player = cga.GetPlayerInfo();

        if (player.hp >= player.maxhp) {
            clearInterval(timer);

            log(
                '治疗完成，HP已回满：' +
                player.hp + '/' + player.maxhp
            );

            // 治疗完成后人物仍在魔法大学内部，继续卖魔石
            sellStones();
            return;
        }

        if (Date.now() - start > CONFIG.healTimeout) {
            clearInterval(timer);

            fail(
                '护士治疗超时，HP未回满（' +
                player.hp + '/' + player.maxhp +
                '），请检查菜单选择或金币是否足够'
            );
        }
    }, 500);
}


/* =========================
   杂货店出售魔石
========================= */

function sellStones() {
    if (stopped) return;

    if (currentMap() !== CONFIG.universityInsideMap) {
        fail('前往技术室前地图不是魔法大学内部：' + currentMap());
        return;
    }

    var stones = getStoneSellArray();

    if (stones.length === 0) {
        log('背包中没有名称严格等于“魔石”的物品，跳过出售');
        returnToFarm();
        return;
    }

    log('筛选到魔石物品数量：' + stones.length);

    walk([
        [
            CONFIG.techRoomDoorX,
            CONFIG.techRoomDoorY,
            CONFIG.techRoomMap
        ],
        [
            CONFIG.sellerStandX,
            CONFIG.sellerStandY
        ]
    ], function() {
        if (stopped) return;

        cga.TurnTo(CONFIG.sellerNpcX, CONFIG.sellerNpcY);

        cga.AsyncWaitNPCDialog(function(err, dlg) {
            if (stopped) return;

            if (err || !dlg) {
                fail('没有收到技术室商人对话框，未出售任何物品');
                return;
            }

            log('已收到技术室商人对话框');

            cga.ClickNPCDialog(
                0,
                (
                    dlg.message &&
                    dlg.message.charAt(dlg.message.length - 1) === '3'
                ) ? 1 : 0
            );

            cga.AsyncWaitNPCDialog(function(err2, storeDlg) {
                if (stopped) return;

                if (err2 || !storeDlg) {
                    fail('技术室商店菜单未正常打开，未执行出售');
                    return;
                }

                log('开始出售魔石，不出售其他物品');
                cga.SellNPCStore(stones);

                setTimeout(function() {
                    if (stopped) return;

                    log('已提交魔石出售，准备离开技术室');
                    returnToFarm();
                }, 1500);
            });
        });
    });
}


/* =========================
   离开杂货店并返回挂机点
========================= */

function returnToFarm() {
    if (stopped) return;

    var map = currentMap();

    if (map === CONFIG.techRoomMap) {
        log('从技术室返回魔法大学内部');
        walk([[
            CONFIG.techRoomExitX,
            CONFIG.techRoomExitY,
            CONFIG.universityInsideMap
        ]], function() {
            returnToFarm();
        });
        return;
    }

    if (map === CONFIG.universityInsideMap) {
        log('从魔法大学内部前往魔法大学出口');
        walk([[
            CONFIG.universityInsideExitX,
            CONFIG.universityInsideExitY,
            CONFIG.universityMap
        ]], function() {
            returnToFarm();
        });
        return;
    }

    if (map === CONFIG.universityMap) {
        log('从魔法大学出口返回莎莲娜');
        walk([
            [
                CONFIG.universityFarmExitX,
                CONFIG.universityFarmExitY,
                CONFIG.farmMap
            ],
            [CONFIG.farmX, CONFIG.farmY]
        ], function() {
            log('已返回莎莲娜挂机点');
            startFarm();
        });
        return;
    }

    if (map === CONFIG.farmMap) {
        var p = currentXY();
        if (p.x === CONFIG.farmX && p.y === CONFIG.farmY) {
            startFarm();
        } else {
            walk([[CONFIG.farmX, CONFIG.farmY]], function() {
                startFarm();
            });
        }
        return;
    }

    fail('准备返回挂机点时遇到未支持地图：' + map);
}


/* =========================
   插件启动
========================= */

function begin() {
    if (!cga) {
        console.log('未找到 global.cga，请确认由通用挂机脚本加载');
        return;
    }

    var map = currentMap();

    if (map === CONFIG.farmMap) {
        log('当前在莎莲娜，准备开始挂机');
        startFarm();
        return;
    }

    if (map === CONFIG.universityMap ||
        map === CONFIG.universityInsideMap ||
        map === CONFIG.techRoomMap) {
        log('启动位置在魔法大学区域，先返回莎莲娜挂机点');
        returnToFarm();
        return;
    }

    fail(
        '启动地图仅支持莎莲娜或魔法大学区域。当前地图：' +
        map +
        '。请先手动到莎莲娜或魔法大学区域再启动'
    );
}


/* =========================
   CGAssistant 插件接口
========================= */

module.exports = {

    inputcb: function(cb) {
        var table = global.configTable || {};
        var saved = table.forceMoveDir;

        if (
            typeof saved === 'number' &&
            saved >= 0 &&
            saved <= 7
        ) {
            CONFIG.forceMoveDir = saved;
            cb(null);
            return;
        }

        log(
            '请输入ForceMove方向（0-7）。' +
            '建议先在挂机点测试方向'
        );

        cga.waitForChatInput(function(msg, index) {
            var dir =
                (index !== null && index !== undefined)
                    ? index
                    : parseInt(msg, 10);

            if (
                !Number.isInteger(dir) ||
                dir < 0 ||
                dir > 7
            ) {
                log('方向无效，请输入0到7的整数');
                return true;
            }

            CONFIG.forceMoveDir = dir;

            if (global.configTable) {
                global.configTable.forceMoveDir = dir;
            }

            log('已设置ForceMove方向：' + dir);

            cb(null);
            return false;
        });
    },

    loadconfig: function(obj) {
        if (
            obj &&
            typeof obj.forceMoveDir === 'number' &&
            obj.forceMoveDir >= 0 &&
            obj.forceMoveDir <= 7
        ) {
            CONFIG.forceMoveDir = obj.forceMoveDir;
        }

        return true;
    },

    execute: function() {
        stopped = false;
        interruptFarm = false;
        monitoringFarmMove = false;
        begin();
    }
};