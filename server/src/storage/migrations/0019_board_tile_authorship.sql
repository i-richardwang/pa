-- 随简报结晶写入的文本瓦片记下撰写时的数据版本，供动态看板提示叙述已落后于图表；人工撰写或改写的文本为空。
ALTER TABLE kernel_board_tile ADD COLUMN authored_publication_version TEXT;
