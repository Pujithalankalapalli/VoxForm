from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    azure_speech_key: str = ""
    azure_speech_region: str = ""
    database_url: str
    openai_api_key: str = ""
    groq_api_key: str = ""
    jwt_secret_key: str = ""
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    webhook_signing_secret: str = ""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    @field_validator("database_url", mode="before")
    @classmethod
    def normalize_database_url(cls, value: object) -> object:
        if not isinstance(value, str):
            return value

        cleaned = value.strip().strip('"').strip("'")
        # Guard against accidental values like "DATABASE_URL=postgresql://..."
        while cleaned.upper().startswith("DATABASE_URL="):
            cleaned = cleaned.split("=", 1)[1].strip()
        return cleaned


settings = Settings()
