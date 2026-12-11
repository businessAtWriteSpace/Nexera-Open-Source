import apiClient from "./apiClient";

const PLATFORM_ADMIN_BASE = "/api/admin";

const adminHealthService = {
  async getHealth() {
    const { data } = await apiClient.get(`${PLATFORM_ADMIN_BASE}/health`);
    return data;
  },
};

export default adminHealthService;
