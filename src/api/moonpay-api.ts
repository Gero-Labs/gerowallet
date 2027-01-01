import axios from 'axios';
import { parseHttpError } from '@/shared/utils/parser';

const axiosInstance = axios.create({
  baseURL: import.meta.env['VITE_BACKEND_URL'],
  timeout: 120000,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  },
});

/** `moonPaySign` answers this when the backend refuses buy/sell in the caller's country (HTTP 451). */
export const REGION_RESTRICTED = 'region-restricted';

export default {
  async moonPaySign(url: string): Promise<unknown> {
    try {
      const { data, status } = await axiosInstance.post(`/api/moonpay/sign`, url, {
        headers: {
          'Content-Type': 'application/json',
        },
      });
      if (status === 200) return data;
      return parseHttpError(data);
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 451) return REGION_RESTRICTED;
      return parseHttpError(error);
    }
  }
}
