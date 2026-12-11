# BGA 自动扇出（嘉立创EDA专业版扩展）

v1 面向 0.8 mm pitch 规则方阵 BGA：每球一孔的对角狗骨扇出，先预览后写入。

## 开发

```powershell
.\pack.ps1          # 生成 js/index.js 并打包 dist/bga-fanout-<时间>.eext
node test\geometry.test.js
```

## 安装

客户端 → 扩展管理器 → 导入扩展 → 选 `dist/*.eext`（需登录）。
