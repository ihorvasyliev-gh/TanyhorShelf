-- Тестовые записи, только для локальной проверки. В боевую базу не заливать.
INSERT INTO items (type, title, original_title, year, description, poster_url, status, meta, source, added_by) VALUES
('series', 'Во все тяжкие', 'Breaking Bad', 2008, 'Учитель химии узнаёт, что смертельно болен, и начинает варить метамфетамин, чтобы обеспечить семью.', 'https://image.tmdb.org/t/p/w500/ztkUQFLlC19CCMYHW9o1zWhJRNq.jpg', 'done', '{"seasons":5,"episodes":62,"genres":["драма","криминал"]}', 'tmdb:tv:1396', 'Игорь'),
('series', 'Северные воды', 'The North Water', 2021, 'Бывший военный хирург нанимается на китобойное судно, отправляющееся в Арктику.', NULL, 'want', '{"seasons":1,"episodes":5}', 'tmdb:tv:demo1', 'Таня'),
('movie', 'Дюна: Часть вторая', 'Dune: Part Two', 2024, 'Пол Атрейдес объединяется с фрименами, чтобы отомстить заговорщикам.', 'https://image.tmdb.org/t/p/w500/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg', 'in_progress', '{"runtime":166,"genres":["фантастика","приключения"]}', 'tmdb:movie:693134', 'Игорь'),
('book', 'Мастер и Маргарита', NULL, 1967, NULL, NULL, 'want', '{"author":"Михаил Булгаков","pages":480}', 'openlibrary:demo2', 'Таня'),
('purchase', 'Наушники Sony WH-1000XM5', NULL, NULL, 'Беспроводные наушники с шумоподавлением.', NULL, 'want', NULL, 'link', 'Игорь'),
('game', 'Hades II', NULL, 2025, NULL, NULL, 'want', NULL, 'demo:game', 'Таня');
UPDATE items SET url = 'https://example.com/headphones', price = '12 999 ₴' WHERE type = 'purchase';
