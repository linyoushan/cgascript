/**
 * 杰诺瓦镇外刷魔石 - CGAssistantJS 主插件
 * Version: 0.3.6-pet
 *
 * 流程：
 * 莎莲娜挂机
 * -> 背包空位不足
 * -> 停止遇敌
 * -> 返回杰诺瓦镇
 * -> 医院护士治疗（两阶段确认）
 * -> 医院出口返回杰诺瓦镇
 * -> 杂货店出售魔石
 * -> 返回莎莲娜挂机点
 *
 * 安全规则：
 * 1. 只出售名称严格等于“魔石”的物品。
 * 2. 不调用 getSellStoneItem()。
 * 3. 背包空位少于3格时回村。
 * 4. 只在野外刷怪阶段启用移动中断检查。
 * 5. 护士治疗后必须确认HP回满，否则停止。
 */

var cga = global.cga;

var CONFIG = {
    farmMap: '莎莲娜',
    villageMap: '杰诺瓦镇',
    hospitalMap: '医院',
    storeMap: '杂货店',

    // 莎莲娜挂机点
    farmX: 215,
    farmY: 456,

    // 莎莲娜进入杰诺瓦镇
    farmVillageEntryX: 217,
    farmVillageEntryY: 456,

    // 杰诺瓦镇出村
    villageExitX: 24,
    villageExitY: 40,

    // 医院入口（杰诺瓦镇内）
    hospitalDoorX: 44,
    hospitalDoorY: 33,

    // 医院出口（医院地图内）
    hospitalExitX: 1,
    hospitalExitY: 9,

    // 护士
    nurseStandX: 10,
    nurseStandY: 5,
    nurseNpcX: 12,
    nurseNpcY: 5,

    // 杂货店入口
    storeDoorX: 43,
    storeDoorY: 23,

    // 艾娜
    sellerStandX: 11,
    sellerStandY: 12,
    sellerNpcX: 13,
    sellerNpcY: 12,

    // 杂货店出口
    storeExitX: 9,
    storeExitY: 16,

    // 少于3格空位回村
    emptySlotsToReturn: 1,

    // ForceMove方向
    forceMoveDir: 0,

    // 护士治疗等待时间
    healTimeout: 20000
};

var stopped = false;

// 仅用于野外刷怪阶段的移动中断
var interruptFarm = false;
var monitoringFarmMove = false;
var farmMoveRunning = false;

var activeMonitor = null;
var registeredThink = false;


/* =========================
   基础函数
========================= */

function log(msg) {
    console.log('[杰诺瓦刷魔石] ' + msg);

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
        '[杰诺瓦刷魔石] 安全停止：' + msg,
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
   返回杰诺瓦镇
========================= */

function returnToVillage() {
    if (stopped) return;

    interruptFarm = true;

    waitFarmStopped(function() {
        monitoringFarmMove = false;
        log('已停止遇敌，准备回村');

        // 人物低血或任一随身宠物低蓝时去医院。
        function continueReturnAtVillage() {
            var player = cga.GetPlayerInfo();

            if (!player) {
                fail('无法读取人物血量，停止回村流程');
                return;
            }

            var pets = getPetsNeedingMP();

            if (player.hp < 1000 || pets.length > 0) {
                log(
                    '当前 HP ' + player.hp + '/' + player.maxhp +
                    '，低蓝宠物数量=' + pets.length + '，前往医院补给'
                );
                healAtHospital();
            } else {
                log(
                    '当前 HP ' + player.hp + '/' + player.maxhp +
                    '，宠物无需回蓝，跳过医院，直接卖魔石'
                );
                sellStones();
            }
        }

        var map = currentMap();

        if (map === CONFIG.farmMap) {
            log('从莎莲娜进入杰诺瓦镇');

            walk([[
                CONFIG.farmVillageEntryX,
                CONFIG.farmVillageEntryY,
                CONFIG.villageMap
            ]], function() {
                continueReturnAtVillage();
            });

            return;
        }

        if (map === CONFIG.villageMap) {
            continueReturnAtVillage();
            return;
        }

        fail('回村时遇到未支持地图：' + map);
    }, 180000);
}


/* =========================
   医院治疗
========================= */

function getPetsNeedingMP() {
    return cga.GetPetsInfo().filter(function(pet) {
        return pet.mp < 100 && pet.mp < pet.maxmp;
    });
}

function healAtHospital() {
    if (stopped) return;

    if (currentMap() !== CONFIG.villageMap) {
        fail('进入医院前地图不是杰诺瓦镇：' + currentMap());
        return;
    }

    walk([
        [CONFIG.hospitalDoorX, CONFIG.hospitalDoorY, CONFIG.hospitalMap],
        [CONFIG.nurseStandX, CONFIG.nurseStandY]
    ], function() {
        var player = cga.GetPlayerInfo();
        if (player.hp < 1000) {
            talkToNurse(2, '回复生命力', function(menu) {
                waitForFullHP(function() {
                    healPetsAtHospital(menu);
                });
            });
        } else {
            healPetsAtHospital();
        }
    });
}

function talkToNurse(menuIndex, action, cb, menu) {
    if (stopped) return;

    function selectService(err1, dlg1) {
        if (stopped) return;

        if (err1 || !dlg1) {
            fail('没有收到护士第一次对话框', err1);
            return;
        }

        if (dlg1.type !== 2) {
            fail('护士窗口不是预期的服务菜单：' + JSON.stringify(dlg1));
            return;
        }

        log('护士' + action + '，选择菜单索引=' + menuIndex);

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

            // 先处理补给结果窗口，避免下一轮对话误读未关闭的“确定”窗口。
            cga.AsyncWaitNPCDialog(function(err3, dlg3) {
                if (stopped) return;

                if (err3 || !dlg3) {
                    fail('没有收到护士' + action + '结果窗口', err3);
                    return;
                }

                log('护士' + action + '结果：' + JSON.stringify(dlg3));

                if (dlg3.type !== 0 || dlg3.options !== 1) {
                    fail('护士补给结果不是预期的确定窗口：' +
                        JSON.stringify(dlg3));
                    return;
                }

                // “确定”会自动返回服务菜单，先接收它，再继续下一项补给。
                cga.AsyncWaitNPCDialog(function(err4, nextMenu) {
                    if (stopped) return;

                    if (err4 || !nextMenu) {
                        fail('护士补给后没有返回服务菜单', err4);
                        return;
                    }

                    if (nextMenu.type !== 2) {
                        fail('护士补给后返回的不是服务菜单：' +
                            JSON.stringify(nextMenu));
                        return;
                    }

                    cb(nextMenu);
                }, CONFIG.healTimeout);

                if (cga.ClickNPCDialog(1, -1) === false) {
                    fail('点击护士补给结果确定按钮失败');
                    return;
                }
            }, CONFIG.healTimeout);

            if (cga.ClickNPCDialog(confirmOption, -1) === false) {
                fail('点击护士治疗确认按钮失败');
                return;
            }
        }, CONFIG.healTimeout);

        if (cga.ClickNPCDialog(0, menuIndex) === false) {
            fail('选择护士' + action + '菜单失败');
        }
    }

    if (menu) {
        selectService(null, menu);
    } else {
        cga.AsyncWaitNPCDialog(selectService, CONFIG.healTimeout);
        cga.TurnTo(CONFIG.nurseNpcX, CONFIG.nurseNpcY);
    }
}

function healPetsAtHospital(menu) {
    if (stopped) return;

    var targets = getPetsNeedingMP();
    if (targets.length === 0) {
        leaveHospital();
        return;
    }

    // 护士第三项是宠物补给，CGA使用索引4，而不是普通列表索引2。
    talkToNurse(4, '宠物补给', function() {
        var start = Date.now();
        var timer = setInterval(function() {
            if (stopped) {
                clearInterval(timer);
                return;
            }

            var pets = cga.GetPetsInfo();
            var remaining = [];
            for (var i = 0; i < targets.length; i++) {
                var pet = pets.find(function(current) {
                    return current.index === targets[i].index;
                });
                if (!pet) {
                    clearInterval(timer);
                    fail('宠物补给期间目标宠物消失，停止后续流程');
                    return;
                }
                if (pet.mp < pet.maxmp) {
                    remaining.push(pet);
                }
            }

            if (remaining.length === 0) {
                clearInterval(timer);
                log('已确认低蓝宠物全部回满MP');
                leaveHospital();
                return;
            }

            if (Date.now() - start > CONFIG.healTimeout) {
                clearInterval(timer);
                fail('宠物补给超时，请检查金币和护士菜单；未回满MP：' +
                    remaining.map(function(pet) {
                        return pet.name + '(' + pet.mp + '/' + pet.maxmp + ')';
                    }).join('、'));
            }
        }, 500);
    }, menu);
}

/* =========================
   等待护士治疗完成
========================= */

function waitForFullHP(cb) {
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

            cb();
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
   医院出口
========================= */

function leaveHospital() {
    if (stopped) return;

    if (currentMap() !== CONFIG.hospitalMap) {
        fail('准备离开医院时地图不正确：' + currentMap());
        return;
    }

    log(
        '治疗完成，前往医院出口（' +
        CONFIG.hospitalExitX + ',' +
        CONFIG.hospitalExitY + '）'
    );

    // 医院地图内走到(1,9)，切换回杰诺瓦镇
    walk([[
        CONFIG.hospitalExitX,
        CONFIG.hospitalExitY,
        CONFIG.villageMap
    ]], function() {
        if (stopped) return;

        if (currentMap() !== CONFIG.villageMap) {
            fail('医院出口切换后没有返回杰诺瓦镇');
            return;
        }

        log('已离开医院，返回杰诺瓦镇');
        sellStones();
    });
}


/* =========================
   杂货店出售魔石
========================= */

function sellStones() {
    if (stopped) return;

    if (currentMap() !== CONFIG.villageMap) {
        fail('前往杂货店前地图不是杰诺瓦镇：' + currentMap());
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
            CONFIG.storeDoorX,
            CONFIG.storeDoorY,
            CONFIG.storeMap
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
                fail('没有收到艾娜对话框，未出售任何物品');
                return;
            }

            log('已收到艾娜对话框');

            // 根据商店对话菜单选择进入商店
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
                    fail('艾娜商店菜单未正常打开，未执行出售');
                    return;
                }

                // 只提交严格筛选的魔石列表
                log('开始出售魔石，不出售其他物品');

                cga.SellNPCStore(stones);

                setTimeout(function() {
                    if (stopped) return;

                    log('已提交魔石出售，准备离开杂货店');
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

    if (currentMap() === CONFIG.storeMap) {
        log(
            '从杂货店出口（' +
            CONFIG.storeExitX + ',' +
            CONFIG.storeExitY +
            '）返回杰诺瓦镇'
        );

        walk([[
            CONFIG.storeExitX,
            CONFIG.storeExitY,
            CONFIG.villageMap
        ]], function() {
            returnToFarm();
        });

        return;
    }

    if (currentMap() !== CONFIG.villageMap) {
        fail('准备返回挂机点时地图不正确：' + currentMap());
        return;
    }

    log('从杰诺瓦镇返回莎莲娜挂机点');

    walk([
        [
            CONFIG.villageExitX,
            CONFIG.villageExitY,
            CONFIG.farmMap
        ],
        [
            CONFIG.farmX,
            CONFIG.farmY
        ]
    ], function() {
        log('已返回莎莲娜挂机点');
        startFarm();
    });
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

    if (map === CONFIG.villageMap) {
        log('当前在杰诺瓦镇，先前往莎莲娜挂机点');

        walk([
            [
                CONFIG.villageExitX,
                CONFIG.villageExitY,
                CONFIG.farmMap
            ],
            [
                CONFIG.farmX,
                CONFIG.farmY
            ]
        ], function() {
            startFarm();
        });

        return;
    }

    fail(
        '启动地图仅支持莎莲娜或杰诺瓦镇。当前地图：' +
        map +
        '。请先手动到杰诺瓦镇或莎莲娜再启动'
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