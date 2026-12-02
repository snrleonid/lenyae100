import json
import os
import math
from collections import defaultdict, deque
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from .database import Base, engine, get_db
from .models import Progress, User, utc_now
from .schemas import (
    AnswerInput,
    FactReadInput,
    LoginInput,
    ProgressSyncInput,
    RegisterInput,
    TrainerResultInput,
)
from .security import (
    SESSION_COOKIE,
    SESSION_DAYS,
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)

BASE_DIR = Path(__file__).resolve().parents[1]
FRONTEND_DIR = BASE_DIR / "frontend"
CONTENT_PATH = FRONTEND_DIR / "game-data.json"
POLICY_VERSION = "2026-12-01"
LOCAL_TZ = ZoneInfo("Europe/Moscow")
APP_ENV = os.getenv("APP_ENV", "development").lower()
COOKIE_SECURE = APP_ENV == "production"

with CONTENT_PATH.open("r", encoding="utf-8") as content_file:
    GAME_DATA = json.load(content_file)

QUESTION_LOOKUP: dict[tuple[str, str], dict] = {}
QUEST_COUNTS: dict[str, int] = {}
VALID_FACT_IDS = {fact["id"] for fact in GAME_DATA["facts"]}
for quest in GAME_DATA["quests"]:
    QUEST_COUNTS[quest["id"]] = len(quest["questions"])
    for question in quest["questions"]:
        QUESTION_LOOKUP[(quest["id"], question["id"])] = question

Base.metadata.create_all(bind=engine)

app = FastAPI(
    title="Финансовый детектив API",
    version="1.0.0",
    description="Учебная платформа по финансовой грамотности и цифровой безопасности.",
    docs_url="/api/docs" if APP_ENV != "production" else None,
    redoc_url=None,
)

# Для штатной схемы фронтенд и API работают с одного домена. CORS намеренно не открыт.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type"],
)

# Простой локальный лимитер для защиты форм входа. Для нескольких рабочих процессов
# замените его на общий Redis-лимитер или ограничение на уровне reverse proxy.
AUTH_ATTEMPTS: dict[str, deque[datetime]] = defaultdict(deque)
AUTH_WINDOW = timedelta(minutes=10)
AUTH_LIMIT = 12


@app.middleware("http")
async def security_headers_and_origin_check(request: Request, call_next):
    if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.url.path.startswith("/api/"):
        origin = request.headers.get("origin")
        host = request.headers.get("host", "")
        if origin:
            origin_host = urlsplit(origin).netloc
            if origin_host and origin_host.lower() != host.lower():
                return JSONResponse(status_code=403, content={"detail": "Запрос отклонён: источник не совпадает с сайтом."})

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; "
        "frame-ancestors 'none'; form-action 'self'"
    )
    return response


app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


@app.get("/", include_in_schema=False)
def home():
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/healthz", include_in_schema=False)
def healthz():
    return {"status": "ok"}


def current_date() -> date:
    return datetime.now(LOCAL_TZ).date()


def update_streak(progress: Progress) -> None:
    today = current_date()
    today_text = today.isoformat()
    if progress.last_active_date == today_text:
        return
    if progress.last_active_date:
        try:
            previous = date.fromisoformat(progress.last_active_date)
        except ValueError:
            previous = None
        if previous == today - timedelta(days=1):
            progress.streak += 1
        else:
            progress.streak = 1
    else:
        progress.streak = 1
    progress.last_active_date = today_text


def sanitise_answers(items: list[AnswerInput] | list[dict]) -> list[dict]:
    cleaned: dict[tuple[str, str], dict] = {}
    for item in items:
        data = item.model_dump() if isinstance(item, AnswerInput) else item
        quest_id = str(data.get("quest_id", ""))
        question_id = str(data.get("question_id", ""))
        selected_index = data.get("selected_index")
        question = QUESTION_LOOKUP.get((quest_id, question_id))
        if question is None or not isinstance(selected_index, int):
            continue
        if selected_index < 0 or selected_index >= len(question["options"]):
            continue
        cleaned[(quest_id, question_id)] = {
            "quest_id": quest_id,
            "question_id": question_id,
            "selected_index": selected_index,
        }
    return list(cleaned.values())


def calculate_quiz_totals(answers: list[dict]) -> tuple[int, int, list[str], int, int]:
    xp = 0
    coins = 0
    correct_count = 0
    answered_count = 0
    by_quest: dict[str, set[str]] = defaultdict(set)
    for answer in answers:
        question = QUESTION_LOOKUP.get((answer["quest_id"], answer["question_id"]))
        if not question:
            continue
        answered_count += 1
        by_quest[answer["quest_id"]].add(answer["question_id"])
        if answer["selected_index"] == question["correct"]:
            xp += 20
            coins += 3
            correct_count += 1
        else:
            xp += 5
            coins += 1

    completed = []
    for quest_id, total in QUEST_COUNTS.items():
        if len(by_quest.get(quest_id, set())) == total:
            completed.append(quest_id)
            xp += 30
            coins += 10
    return xp, coins, completed, correct_count, answered_count


def progress_payload(progress: Progress) -> dict:
    answers = sanitise_answers(progress.answers or [])
    quiz_xp, quiz_coins, completed, correct_count, answered_count = calculate_quiz_totals(answers)
    return {
        "xp": quiz_xp + progress.extra_xp,
        "coins": quiz_coins + progress.extra_coins,
        "streak": progress.streak,
        "last_active_date": progress.last_active_date,
        "answers": answers,
        "completed_quests": completed,
        "favorites": list(progress.favorites or []),
        "read_facts": list(progress.read_facts or []),
        "correct_answers": correct_count,
        "answered_questions": answered_count,
        "extra_xp": progress.extra_xp,
        "extra_coins": progress.extra_coins,
        "last_fact_date": progress.last_fact_date,
        "trainer_rewards": progress.trainer_rewards or {},
    }


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "login": user.login,
        "nickname": user.nickname,
        "avatar": user.avatar,
    }


def set_session_cookie(response: Response, user: User) -> None:
    token = create_access_token(user.id, user.token_version)
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=SESSION_DAYS * 24 * 60 * 60,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        path="/",
    )


def auth_rate_limit(request: Request) -> None:
    host = request.client.host if request.client else "unknown"
    now = datetime.now()
    attempts = AUTH_ATTEMPTS[host]
    while attempts and now - attempts[0] > AUTH_WINDOW:
        attempts.popleft()
    if len(attempts) >= AUTH_LIMIT:
        raise HTTPException(status_code=429, detail="Слишком много попыток. Попробуй снова позже.")
    attempts.append(now)


def get_current_user_optional(request: Request, db: Session) -> User | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    payload = decode_access_token(token)
    if not payload:
        return None
    try:
        user_id = int(payload.get("sub", ""))
        token_version = int(payload.get("ver", 0))
    except (TypeError, ValueError):
        return None
    user = db.scalar(select(User).options(joinedload(User.progress)).where(User.id == user_id, User.is_active.is_(True)))
    if not user or user.token_version != token_version:
        return None
    return user


def get_current_user(request: Request, db: Session = Depends(get_db)) -> User:
    user = get_current_user_optional(request, db)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Войди в аккаунт, чтобы сохранить прогресс.")
    return user


def ensure_progress(user: User, db: Session) -> Progress:
    if user.progress:
        return user.progress
    progress = Progress(user_id=user.id)
    db.add(progress)
    db.flush()
    return progress


def round_to_step(value: float, step: int = 100) -> int:
    """Округление вверх при ровно половине шага, как в Math.round браузера."""
    return int(math.floor(float(value) / step + 0.5) * step)


def budget_ranges(income: int, housing_cost: int) -> dict[str, tuple[int, int]]:
    return {
        "food": (round_to_step(income * 0.18), round_to_step(income * 0.34)),
        "housing": (housing_cost, round_to_step(housing_cost * 1.15)),
        "transport": (round_to_step(income * 0.04), round_to_step(income * 0.15)),
        "savings": (round_to_step(income * 0.10), round_to_step(income * 0.55)),
        "fun": (round_to_step(income * 0.04), round_to_step(income * 0.20)),
    }


def calculate_budget_score(result: TrainerResultInput) -> int:
    expected_keys = {"food", "housing", "transport", "savings", "fun"}
    allocations = result.budget_allocations or {}
    if set(allocations) != expected_keys:
        raise HTTPException(status_code=400, detail="Для проверки бюджета нужны все пять конвертов.")
    if any(value < 0 or value > 200000 for value in allocations.values()):
        raise HTTPException(status_code=400, detail="Суммы конвертов должны быть в допустимом диапазоне.")

    # Старые гостевые результаты из предыдущей версии сайта могут прийти при
    # первом входе пользователя. Сохраняем совместимость для прежней схемы 35 000 ₽.
    if not result.scenario_id:
        if any(value > 35000 for value in allocations.values()) or sum(allocations.values()) != 35000:
            raise HTTPException(status_code=400, detail="Старый результат бюджета имеет неверный общий баланс.")
        event = next((item for item in GAME_DATA["budget_events"] if item["id"] == result.event_id), None)
        if not event or "cost" not in event:
            raise HTTPException(status_code=400, detail="Учебное событие не найдено.")
        remaining = allocations["savings"] - event["cost"]
        return 5 if remaining >= 1500 else 3 if remaining >= 0 else 1

    scenario = next((item for item in GAME_DATA.get("budget_scenarios", []) if item["id"] == result.scenario_id), None)
    goal = next((item for item in GAME_DATA.get("budget_goals", []) if item["id"] == result.goal_id), None)
    if not scenario or not goal or result.income is None or result.housing_cost is None or result.event_cost is None:
        raise HTTPException(status_code=400, detail="Данные случайной ситуации или цели неполные.")

    income = result.income
    if income < scenario["income_min"] or income > scenario["income_max"] or income % 1000 != 0:
        raise HTTPException(status_code=400, detail="Доход не соответствует выбранной учебной ситуации.")

    housing_min = round_to_step(income * scenario["housing_min_percent"], 500)
    housing_max = round_to_step(income * scenario["housing_max_percent"], 500)
    housing_cost = result.housing_cost
    if housing_cost % 500 != 0 or housing_cost < housing_min or housing_cost > housing_max:
        raise HTTPException(status_code=400, detail="Расходы на жильё не соответствуют выбранной ситуации.")

    event = next((item for item in GAME_DATA["budget_events"] if item["id"] == result.event_id), None)
    if not event:
        raise HTTPException(status_code=400, detail="Учебное событие не найдено.")
    event_cost = result.event_cost
    if event_cost % 100 != 0 or not event["min_cost"] <= event_cost <= event["max_cost"]:
        raise HTTPException(status_code=400, detail="Стоимость случайного события недопустима.")

    if sum(allocations.values()) != income:
        raise HTTPException(status_code=400, detail="Сумма пяти конвертов должна точно равняться доходу.")

    ranges = budget_ranges(income, housing_cost)
    within = all(ranges[key][0] <= allocations[key] <= ranges[key][1] for key in expected_keys)
    needs_met = (
        allocations["food"] >= ranges["food"][0]
        and allocations["housing"] >= ranges["housing"][0]
        and allocations["transport"] >= ranges["transport"][0]
    )
    event_covered = allocations[event["charged_to"]] >= event_cost
    reserve_after_event = allocations["savings"] - (event_cost if event["charged_to"] == "savings" else 0)
    reserve_target = max(1000, round_to_step(income * 0.05))
    no_overspend = all(allocations[key] <= ranges[key][1] for key in expected_keys)
    goal_met = allocations["savings"] >= goal["monthly_target"]

    score = 1
    if needs_met:
        score = 2
    if needs_met and event_covered:
        score = 3
    if needs_met and event_covered and no_overspend and goal_met and reserve_after_event >= 0:
        score = 4
    if score == 4 and within and reserve_after_event >= reserve_target:
        score = 5
    return score


def calculate_trainer_score(result: TrainerResultInput) -> int:
    if result.mode == "budget":
        return calculate_budget_score(result)

    cards_by_id = {item["id"]: item for item in GAME_DATA["scam_cards"]}
    answers = result.scam_answers
    answer_ids = [item.card_id for item in answers]
    if len(answers) != len(cards_by_id) or len(set(answer_ids)) != len(cards_by_id) or set(answer_ids) != set(cards_by_id):
        raise HTTPException(status_code=400, detail="Для проверки детектора нужны ответы на все учебные карточки.")
    return sum(1 for answer in answers if answer.choice == cards_by_id[answer.card_id]["verdict"])


def apply_trainer_result(progress: Progress, mode: str, score: int) -> dict:
    today_key = current_date().isoformat()
    rewards = dict(progress.trainer_rewards or {})
    today_rewards = dict(rewards.get(today_key, {}))
    if mode in today_rewards:
        return {"awarded": False, "already_awarded": True, **today_rewards[mode]}

    if mode == "budget":
        normalized_score = min(score, 5)
        xp = normalized_score * 4
        coins = normalized_score
    else:
        normalized_score = min(score, 8)
        xp = min(20, normalized_score * 3)
        coins = normalized_score

    reward = {"score": normalized_score, "xp": xp, "coins": coins}
    today_rewards[mode] = reward
    rewards[today_key] = today_rewards
    progress.trainer_rewards = rewards
    progress.extra_xp += xp
    progress.extra_coins += coins
    return {"awarded": True, "already_awarded": False, **reward}


@app.post("/api/auth/register")
def register(data: RegisterInput, request: Request, response: Response, db: Session = Depends(get_db)):
    auth_rate_limit(request)
    if not data.policy_accepted:
        raise HTTPException(status_code=400, detail="Для регистрации нужно подтвердить ознакомление с политикой обработки данных.")
    if not data.guardian_acknowledged:
        raise HTTPException(status_code=400, detail="Подтверди, что регистрацию одобрил законный представитель, если это необходимо.")
    existing = db.scalar(select(User).where(User.login == data.login))
    if existing:
        raise HTTPException(status_code=409, detail="Этот логин уже занят. Выбери другой.")

    user = User(
        login=data.login,
        nickname=data.nickname,
        avatar=data.avatar,
        password_hash=hash_password(data.password),
        policy_version=POLICY_VERSION,
    )
    db.add(user)
    db.flush()
    progress = Progress(user_id=user.id)
    update_streak(progress)
    db.add(progress)
    db.commit()
    db.refresh(user)
    set_session_cookie(response, user)
    return {"user": user_payload(user), "progress": progress_payload(progress)}


@app.post("/api/auth/login")
def login(data: LoginInput, request: Request, response: Response, db: Session = Depends(get_db)):
    auth_rate_limit(request)
    user = db.scalar(select(User).options(joinedload(User.progress)).where(User.login == data.login, User.is_active.is_(True)))
    if not user or not verify_password(data.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Не получилось войти. Проверь логин и пароль.")
    progress = ensure_progress(user, db)
    update_streak(progress)
    db.commit()
    set_session_cookie(response, user)
    return {"user": user_payload(user), "progress": progress_payload(progress)}


@app.post("/api/auth/logout")
def logout(response: Response):
    response.delete_cookie(key=SESSION_COOKIE, path="/", httponly=True, secure=COOKIE_SECURE, samesite="lax")
    return {"ok": True}


@app.get("/api/me")
def me(request: Request, db: Session = Depends(get_db)):
    user = get_current_user_optional(request, db)
    if not user:
        return {"authenticated": False}
    progress = ensure_progress(user, db)
    update_streak(progress)
    db.commit()
    return {"authenticated": True, "user": user_payload(user), "progress": progress_payload(progress)}


@app.get("/api/progress")
def get_progress(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    progress = ensure_progress(user, db)
    return progress_payload(progress)


@app.post("/api/progress/answer")
def submit_answer(data: AnswerInput, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    question = QUESTION_LOOKUP.get((data.quest_id, data.question_id))
    if not question:
        raise HTTPException(status_code=404, detail="Вопрос не найден.")
    if data.selected_index >= len(question["options"]):
        raise HTTPException(status_code=400, detail="Такого варианта ответа нет.")
    progress = ensure_progress(user, db)
    answers = sanitise_answers(progress.answers or [])
    key = (data.quest_id, data.question_id)
    existing = next((item for item in answers if (item["quest_id"], item["question_id"]) == key), None)
    if existing is None:
        answers.append(data.model_dump())
        progress.answers = answers
    update_streak(progress)
    db.commit()
    return progress_payload(progress)


@app.post("/api/progress/sync")
def sync_progress(data: ProgressSyncInput, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    progress = ensure_progress(user, db)
    existing_answers = sanitise_answers(progress.answers or [])
    merged_by_key = {(item["quest_id"], item["question_id"]): item for item in existing_answers}
    for incoming in data.answers:
        key = (incoming.quest_id, incoming.question_id)
        if key not in merged_by_key:
            merged_by_key[key] = incoming.model_dump()
    progress.answers = list(merged_by_key.values())
    # Избранное приходит целиком, поэтому пользователь может не только добавлять, но и удалять карточки.
    progress.favorites = sorted({item for item in data.favorites if item in VALID_FACT_IDS})
    read_facts = {item for item in (progress.read_facts or []) if item in VALID_FACT_IDS}
    read_facts.update(item for item in data.read_facts if item in VALID_FACT_IDS)
    progress.read_facts = sorted(read_facts)
    today_key = current_date().isoformat()
    if data.fact_bonus_claimed and progress.last_fact_date != today_key:
        progress.last_fact_date = today_key
        progress.extra_xp += 10
        progress.extra_coins += 2

    # Бонусы тренажёров пересчитываются сервером и ограничиваются одним начислением
    # на режим в календарный день. Повторный sync не дублирует награду.
    rewards = []
    for result in data.trainer_results:
        score = calculate_trainer_score(result)
        rewards.append(apply_trainer_result(progress, result.mode, score))
    update_streak(progress)
    db.commit()
    return {"progress": progress_payload(progress), "trainer_rewards": rewards}


@app.post("/api/progress/trainer")
def trainer_result(data: TrainerResultInput, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    progress = ensure_progress(user, db)
    score = calculate_trainer_score(data)
    reward = apply_trainer_result(progress, data.mode, score)
    update_streak(progress)
    db.commit()
    return {"reward": reward, "progress": progress_payload(progress)}


@app.post("/api/progress/fact-read")
def fact_read(data: FactReadInput, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if data.fact_id not in VALID_FACT_IDS:
        raise HTTPException(status_code=404, detail="Карточка не найдена.")
    progress = ensure_progress(user, db)
    read_facts = set(progress.read_facts or [])
    read_facts.add(data.fact_id)
    progress.read_facts = sorted(read_facts)
    today_key = current_date().isoformat()
    awarded = progress.last_fact_date != today_key
    if awarded:
        progress.last_fact_date = today_key
        progress.extra_xp += 10
        progress.extra_coins += 2
    update_streak(progress)
    db.commit()
    return {"awarded": awarded, "progress": progress_payload(progress)}


@app.get("/api/leaderboard")
def leaderboard(db: Session = Depends(get_db)):
    rows = db.execute(
        select(User, Progress)
        .join(Progress, Progress.user_id == User.id)
        .where(User.is_active.is_(True))
    ).all()
    results = []
    for user, progress in rows:
        total_xp = progress_payload(progress)["xp"]
        results.append({"nickname": user.nickname, "avatar": user.avatar, "xp": total_xp})
    results.sort(key=lambda item: (-item["xp"], item["nickname"].casefold()))
    return {"items": results[:50]}


@app.delete("/api/account")
def delete_account(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    user.is_active = False
    user.token_version += 1
    db.delete(user)
    db.commit()
    response = JSONResponse({"ok": True, "message": "Аккаунт и связанный прогресс удалены."})
    response.delete_cookie(key=SESSION_COOKIE, path="/", httponly=True, secure=COOKIE_SECURE, samesite="lax")
    return response


@app.exception_handler(404)
async def not_found_handler(request: Request, exc):
    if request.url.path.startswith("/api/"):
        return JSONResponse(status_code=404, content={"detail": "Ресурс не найден."})
    return JSONResponse(status_code=404, content={"detail": "Страница не найдена."})
