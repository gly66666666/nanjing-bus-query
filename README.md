# 南京公交查询

在浏览器中查找南京公交线路、站点和走向图。支持查看已有的返程方向，以及将多条线路并排比较或叠加到图上。

[在线使用](https://gly66666666.github.io/nanjing-bus-query/)

## 数据

本站使用 OpenStreetMap 公交线路关系及其站点。`routes.json` 记录快照保存日期和线路的 OSM 关系编号。资料由社区维护，站序和轨迹覆盖以快照为准，乘车信息以运营方为准。

地图按站位原坐标绘制，距离很近的标记可点开逐个查看。行驶方向使用各自的站序和轨迹。站序缺少首末站证据时标为资料片段。如果至少 2 站且超过或等于 20% 的站位距轨迹超过 250 米，页面只显示站位。

数据版权归 OpenStreetMap 贡献者，按 ODbL 1.0 提供。 [OpenStreetMap 署名与版权](https://www.openstreetmap.org/copyright) · [ODbL 1.0 许可全文](https://opendatacommons.org/licenses/odbl/1-0/)

## 更新与部署

从 OpenStreetMap 导出南京公交线路关系及其成员几何，再导出站点节点和站台中心点。用以下命令生成 `routes.json`。线路关系输入支持 Overpass 的 `elements` 数组或按关系编号索引的对象，站点输入使用 Overpass 的 `elements` 数组。

```sh
node tools/build-osm.cjs routes-input.json stops-input.json YYYY-MM-DD
```

GitHub Pages 从本仓库 `main` 分支根目录托管 `index.html` 和 `routes.json`。本地预览时也从这个目录启动静态文件服务器。
