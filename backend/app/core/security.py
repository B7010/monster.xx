import json
import logging
import os
from typing import Optional, List
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from app.core.config import settings

logger = logging.getLogger("security")
security_scheme = HTTPBearer(auto_error=False)
ADMIN_EMAILS = {"canvaonly322@gmail.com", "balaselvaraja94@gmail.com"}

firebase_initialized = False
firebase_has_credentials = False
try:
    import firebase_admin
    from firebase_admin import credentials, auth
    raw_cred_json = settings.FIREBASE_CREDENTIALS_JSON or os.environ.get("FIREBASE_CREDENTIALS_JSON")
    if raw_cred_json:
        cred_info = json.loads(raw_cred_json)
        cred = credentials.Certificate(cred_info)
        if not firebase_admin._apps:
            firebase_admin.initialize_app(cred, {"projectId": settings.FIREBASE_PROJECT_ID})
        firebase_initialized = True
        firebase_has_credentials = True
        logger.info(f"Firebase Admin SDK initialized from FIREBASE_CREDENTIALS_JSON for project '{settings.FIREBASE_PROJECT_ID}'.")
    elif os.path.exists(settings.FIREBASE_CREDENTIALS_PATH):
        cred = credentials.Certificate(settings.FIREBASE_CREDENTIALS_PATH)
        if not firebase_admin._apps:
            firebase_admin.initialize_app(cred, {"projectId": settings.FIREBASE_PROJECT_ID})
        firebase_initialized = True
        firebase_has_credentials = True
        logger.info(f"Firebase Admin SDK initialized with certificate for project '{settings.FIREBASE_PROJECT_ID}'.")
    elif not firebase_admin._apps:
        try:
            firebase_admin.initialize_app(options={"projectId": settings.FIREBASE_PROJECT_ID})
            firebase_initialized = True
            logger.info(f"Firebase Admin SDK initialized with default options for project '{settings.FIREBASE_PROJECT_ID}'.")
        except Exception as e:
            logger.info(f"Firebase Admin app init note: {e}")
    else:
        firebase_initialized = True
except Exception as e:
    logger.info(f"Firebase Admin module note: {e}")

try:
    from google.oauth2 import id_token as google_id_token
    from google.auth.transport import requests as google_requests
    google_auth_available = True
except Exception as e:
    google_id_token = None
    google_requests = None
    google_auth_available = False
    logger.info(f"Google Auth module note: {e}")


def _verify_with_google_certs(token: str) -> dict:
    if not google_auth_available:
        raise RuntimeError("google-auth is not available for Firebase token verification")
    decoded = google_id_token.verify_firebase_token(
        token,
        google_requests.Request(),
        audience=settings.FIREBASE_PROJECT_ID
    )
    if "uid" not in decoded:
        decoded["uid"] = decoded.get("user_id") or decoded.get("sub")
    return decoded

async def get_current_user(creds: Optional[HTTPAuthorizationCredentials] = Depends(security_scheme)) -> dict:
    if not creds:
        if settings.DEV_MODE:
            return {
                "uid": "usr-admin-1",
                "email": "canvaonly322@gmail.com",
                "name": "System Administrator",
                "role": "admin",
                "department": "Central Administration"
            }
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization Bearer Header"
        )

    token = creds.credentials

    # Fast local developer / test bypass (ONLY permitted if DEV_MODE is True)
    if settings.DEV_MODE and token.startswith("dev-"):
        role = token.replace("dev-", "").lower()
        if role == "admin":
            return {"uid": "usr-admin-1", "email": "canvaonly322@gmail.com", "name": "Admin Balaselvaraja", "role": "admin", "department": "All"}
        elif role == "hod":
            return {"uid": "usr-hod-1", "email": "hod.it@college.edu", "name": "Dr. Ramesh Babu", "role": "hod", "department": "Information Technology"}
        elif role == "teacher":
            return {"uid": "usr-teacher-1", "email": "arun@college.edu", "name": "Arun Kumar", "role": "teacher", "department": "Information Technology"}

    if token.startswith("dev-") and not settings.DEV_MODE:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Developer bypass tokens are strictly forbidden in production mode."
        )

    if firebase_initialized or google_auth_available:
        decoded_token = None
        try:
            if firebase_initialized and firebase_has_credentials:
                from firebase_admin import auth as fb_auth
                try:
                    decoded_token = fb_auth.verify_id_token(token)
                except Exception as admin_err:
                    err_msg = str(admin_err).lower()
                    if google_auth_available and ("default credentials" in err_msg or "credentials" in err_msg):
                        logger.warning(f"firebase_admin ADC/credentials error, falling back to Google public certs: {admin_err}")
                        decoded_token = _verify_with_google_certs(token)
                    else:
                        raise
            elif google_auth_available:
                decoded_token = _verify_with_google_certs(token)
            else:
                from firebase_admin import auth as fb_auth
                decoded_token = fb_auth.verify_id_token(token)
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Invalid or expired Firebase ID token: {str(e)}"
            )

        # Resolve role from claims or database if not directly in token
        user_email = (decoded_token.get("email") or "").strip().lower()
        user_uid = decoded_token.get("uid") or decoded_token.get("user_id") or decoded_token.get("sub")
        if user_uid and "uid" not in decoded_token:
            decoded_token["uid"] = user_uid

        if "role" not in decoded_token:
            try:
                from app.db.mongo import get_db
                db = await get_db()
                or_clauses = []
                if user_uid:
                    or_clauses.append({"firebase_uid": user_uid})
                if user_email:
                    or_clauses.append({"email": user_email})
                    or_clauses.append({"email": decoded_token.get("email")})
                user_doc = await db["users"].find_one({"$or": or_clauses}) if or_clauses else None
                if not user_doc and user_email:
                    # Case-insensitive fallback if stored with mixed case
                    all_users = await db["users"].find().to_list(200)
                    user_doc = next((u for u in all_users if (u.get("email") or "").strip().lower() == user_email), None)
                if user_doc:
                    decoded_token["role"] = user_doc.get("role", "teacher")
                    decoded_token["department"] = user_doc.get("department", "Information Technology")
                    decoded_token["name"] = user_doc.get("name", decoded_token.get("name", "User"))
            except Exception as db_err:
                logger.warning(f"User role lookup failed for {user_email or user_uid}: {db_err}")

        if "role" not in decoded_token and user_email in ADMIN_EMAILS:
            decoded_token["role"] = "admin"
            decoded_token["department"] = decoded_token.get("department") or "Central Administration"
            decoded_token["name"] = decoded_token.get("name") or "Administrator"
            try:
                from app.db.mongo import get_db
                db = await get_db()
                existing_admin = await db["users"].find_one({"email": user_email})
                if not existing_admin:
                    await db["users"].insert_one({
                        "email": user_email,
                        "name": decoded_token["name"],
                        "role": "admin",
                        "department": decoded_token["department"],
                        "firebase_uid": user_uid,
                        "is_active": True
                    })
            except Exception as prov_err:
                logger.warning(f"Owner admin auto-provision note for {user_email}: {prov_err}")

        if "role" not in decoded_token:
            if not settings.DEV_MODE:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="User is not registered in the system."
                )
            decoded_token["role"] = "teacher"

        return decoded_token

    if settings.DEV_MODE:
        return {
            "uid": f"dev-{token[:8]}",
            "email": "dev.user@college.edu",
            "name": "Developer User",
            "role": "admin",
            "department": "Information Technology"
        }

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Firebase Cloud authentication service is required but not configured."
    )

def require_role(allowed_roles: List[str]):
    async def role_checker(current_user: dict = Depends(get_current_user)) -> dict:
        user_role = (current_user.get("role") or current_user.get("claims", {}).get("role", "")).lower()
        if user_role not in [r.lower() for r in allowed_roles]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Forbidden: Requires one of {allowed_roles}, your role is '{user_role}'"
            )
        return current_user
    return role_checker
