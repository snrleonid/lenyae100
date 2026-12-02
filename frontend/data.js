/* Единый каталог контента. Тот же JSON читает сервер для проверки ответов. */
window.FD_DATA_PROMISE = fetch("/static/game-data.json", { cache: "no-cache" })
  .then((response) => {
    if (!response.ok) throw new Error("Не удалось загрузить игровой каталог.");
    return response.json();
  })
  .then((data) => {
    window.FD_DATA = data;
    return data;
  });
